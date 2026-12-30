import { expect, test } from "@playwright/test";
import { waitForAppReady } from "./appReady.js";
import {
  exploreResultFixture,
  denseExploreResultFixture,
  fundAssetsExploreResultFixture,
  etfAumExploreResultFixture,
  tradingExploreResultFixture,
} from "./fixtures/explore-result.js";
import { EN } from "../../src/i18n/en.js";
import { PT_BR } from "../../src/i18n/pt-BR.js";

const KEY = "meridian:portfolio:result:explore";
const fixture = exploreResultFixture();

for (const initial of ["most_traded", "correlation"]) {
  test(`switches cached representatives without reruns or lookups and keeps the cut (${initial})`, async ({
    page,
  }) => {
    let runs = 0;
    let lookups = 0;
    const original = tradingExploreResultFixture(initial);
    await page.route("**/api/cluster", (route) => {
      runs++;
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: JSON.stringify({ type: "done", data: original }) + "\n",
      });
    });
    await page.route("**/api/cluster/fund-assets", (route) => {
      lookups++;
      return route.fulfill({ status: 410, json: { detail: "retired" } });
    });
    await openExplore(page, initial);
    await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
    const slider = page.getByRole("slider", { name: "Inspect clusters", exact: true });
    await expect(slider).toHaveValue("2");
    const table = page
      .getByRole("table")
      .filter({ has: page.getByRole("columnheader", { name: "#", exact: true }) });
    const statistics = () =>
      table
        .getByRole("row")
        .nth(1)
        .getByRole("cell")
        .allTextContents()
        .then((cells) => cells.slice(2));
    const selector = page.getByRole("combobox", { name: EN.explore.representativeMethod });
    await slider.fill("1");
    const before = await statistics();
    await selector.selectOption("correlation");
    await expect(table.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeVisible();
    await selector.selectOption("most_traded");
    await expect(table.getByRole("cell", { name: /BBB.*Synthetic BBB/ })).toBeVisible();
    await expect(slider).toHaveValue("1");
    expect(await statistics()).toEqual(before);
    await expect(page.getByRole("status", { name: EN.common.strategyResultStale })).toHaveCount(0);
    const saved = await page.evaluate(async () => {
      const { readExploreCache } = await import("/src/features/strategy/exploreResultCache.js");
      return readExploreCache();
    });
    expect(saved.clusters).toEqual(original.clusters);
    expect(saved.cluster_cuts).toEqual(original.cluster_cuts);
    expect(saved.provenance).toEqual(original.provenance);
    expect(saved.representative_volume).toEqual(original.representative_volume);
    expect(saved._request_payload.representative_method).toBe(initial);
    await expect
      .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.status, KEY))
      .toBe("ready");
    await page.reload();
    await waitForAppReady(page);
    await expect(selector).toHaveValue("most_traded");
    await expect(table.getByRole("cell", { name: /BBB.*Synthetic BBB/ })).toBeVisible();
    await selector.selectOption("correlation");
    await expect(table.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeVisible();
    await selector.selectOption("most_traded");
    await expect(table.getByRole("cell", { name: /BBB.*Synthetic BBB/ })).toBeVisible();
    await page.getByRole("button", { name: "EN", exact: true }).click();
    await page.getByRole("button", { name: "PT", exact: true }).click();
    await table.scrollIntoViewIfNeeded();
    await expect(page.getByRole("columnheader", { name: PT_BR.explore.mostTraded })).toBeVisible();
    expect(runs).toBe(1);
    expect(lookups).toBe(0);
  });
}

test("clears the complete cached run including both representative choices", async ({ page }) => {
  let runs = 0;
  await page.route("**/api/cluster", (route) => {
    runs++;
    return route.fulfill({
      contentType: "application/x-ndjson",
      body: JSON.stringify({ type: "done", data: tradingExploreResultFixture() }) + "\n",
    });
  });
  await openExplore(page, "most_traded");
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Inspect clusters", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), KEY)).toBe("null");
  await page.reload();
  await waitForAppReady(page);
  await expect(page.getByRole("slider", { name: "Inspect clusters", exact: true })).toHaveCount(0);
  expect(runs).toBe(1);
});

async function openExplore(page, method = "correlation") {
  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "STRATEGY", exact: true }).click();
  await page.getByRole("button", { name: "EXPLORE", exact: true }).click();
  if (method)
    await page
      .getByRole("combobox", { name: EN.explore.representativeMethod })
      .selectOption(method);
}

for (const [basis, makeResult] of [
  ["legacy proxy", fundAssetsExploreResultFixture],
  ["ETF AUM", etfAumExploreResultFixture],
  ["correlation", exploreResultFixture],
]) {
  test(`keeps older ${basis} results inspectable without inventing trading evidence`, async ({
    page,
  }) => {
    let requests = 0;
    const original = makeResult();
    await page.route("**/api/cluster", (route) => {
      requests++;
      return route.fulfill({
        contentType: "application/x-ndjson",
        body: JSON.stringify({ type: "done", data: original }) + "\n",
      });
    });
    await openExplore(page);
    await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
    const selector = page.getByRole("combobox", { name: EN.explore.representativeMethod });
    const slider = page.getByRole("slider", { name: "Inspect clusters", exact: true });
    await expect(page.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeVisible();
    await selector.selectOption("most_traded");
    await expect(page.getByText(EN.explore.tradingLegacy)).toBeVisible();
    await expect(page.getByRole("cell", { name: /BBB.*Synthetic BBB/ })).toHaveCount(0);
    await slider.fill("1");
    await expect
      .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.status, KEY))
      .toBe("ready");
    await page.reload();
    await waitForAppReady(page);
    await expect(page.getByText(EN.explore.tradingLegacy)).toBeVisible();
    await selector.selectOption("correlation");
    await expect(page.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeVisible();
    await expect(page.getByRole("link", { name: EN.explore.etfAumSource })).toHaveCount(0);
    const saved = await page.evaluate(async () => {
      const { readExploreCache } = await import("/src/features/strategy/exploreResultCache.js");
      return readExploreCache();
    });
    expect(saved.clusters).toEqual(original.clusters);
    expect(saved.representative_selection).toEqual(original.representative_selection);
    expect(saved.representative_volume).toBeUndefined();
    expect(requests).toBe(1);
  });
}

test("keeps ties and partial trading coverage explicit across cuts and reload", async ({
  page,
}) => {
  const result = tradingExploreResultFixture();
  const rows = result.representative_volume.observations;
  rows.BBB = { ...rows.AAA };
  rows.DDD = { status: "invalid_volume", value: null, daily_dollar_volume: null };
  for (const cut of Object.values(result.cluster_cuts)) {
    for (const cluster of cut.clusters)
      cluster.representative = cluster.tickers.includes("CCC")
        ? "CCC"
        : cluster.tickers.includes("AAA")
          ? "AAA"
          : null;
  }
  await page.route("**/api/cluster", (route) =>
    route.fulfill({
      contentType: "application/x-ndjson",
      body: JSON.stringify({ type: "done", data: result }) + "\n",
    })
  );
  await openExplore(page, "most_traded");
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const table = page
    .getByRole("table")
    .filter({ has: page.getByRole("columnheader", { name: /Most traded/ }) });
  const slider = page.getByRole("slider", { name: "Inspect clusters", exact: true });
  await expect(table.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeVisible();
  const partialHelp = table.getByRole("button", { name: "Information: CCC", exact: true });
  await partialHelp.hover();
  await expect(page.getByRole("tooltip")).toHaveText(EN.exploreInfo.tradingPartial);
  await page.keyboard.press("Escape");
  await partialHelp.focus();
  await partialHelp.press("Enter");
  await expect(page.getByRole("tooltip")).toHaveText(EN.exploreInfo.tradingPartial);
  await page.keyboard.press("Escape");
  await slider.fill("1");
  await expect(table.getByRole("cell", { name: /CCC.*Synthetic CCC/ })).toBeVisible();
  await slider.fill("3");
  await table.getByRole("button", { name: "Information: Most traded", exact: true }).last().hover();
  await expect(page.getByRole("tooltip")).toHaveText(EN.exploreInfo.tradingUnavailable);
  await page.keyboard.press("Escape");
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.status, KEY))
    .toBe("ready");
  await page.reload();
  await waitForAppReady(page);
  await expect(slider).toHaveValue("2");
  await expect(table.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeVisible();
  await expect(table.getByRole("cell", { name: /CCC.*Synthetic CCC/ })).toBeVisible();
});

test("fits dense charts and keeps help inline at 390px", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  let runs = 0;
  await page.route("**/api/cluster", (route) => {
    runs++;
    return route.fulfill({
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "done", data: denseExploreResultFixture() })}\n`,
    });
  });
  await openExplore(page);
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const tt = PT_BR.explore;
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.getByRole("button", { name: PT_BR.common.sidebar.openSettings, exact: true }).click();
  const representativeChoice = page.getByRole("combobox", { name: tt.representativeMethod });
  await representativeChoice.scrollIntoViewIfNeeded();
  await expect(representativeChoice).toBeVisible();
  await expect(
    representativeChoice.getByRole("option", { name: tt.mostTraded, exact: true })
  ).toHaveCount(1);
  await representativeChoice.locator("..").screenshot({
    path: testInfo.outputPath("representative-selector-390.png"),
  });
  await page.getByRole("button", { name: PT_BR.common.sidebar.closeSettings, exact: true }).click();
  for (const id of ["dendrogram", "correlation-matrix", "co-association-matrix"]) {
    const viewport = page.getByTestId(`${id}-scroll`);
    const controls =
      id === "dendrogram"
        ? page.getByRole("group", { name: tt.dendrogram, exact: true })
        : viewport.locator("..").getByRole("group");
    await controls.scrollIntoViewIfNeeded();
    const fit = controls.getByRole("button", { name: tt.fitWidth, exact: true });
    await fit.click();
    await expect
      .poll(() => viewport.evaluate((e) => e.scrollWidth - e.clientWidth))
      .toBeLessThanOrEqual(1);
    const content = viewport.locator(":scope > *");
    const originalText = await content.textContent();
    const branch =
      id === "dendrogram"
        ? content.getByRole("button", { name: /: 2 ETFs.*SYN000, SYN001/ })
        : null;
    if (branch) {
      await branch.focus();
      await branch.press("Space");
    }
    await controls.getByRole("button", { name: tt.zoomIn, exact: true }).click();
    await expect
      .poll(() => viewport.evaluate((e) => e.scrollWidth / e.clientWidth))
      .toBeGreaterThan(1.4);
    if (branch) {
      await expect(branch).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
    } else {
      const zoomIn = controls.getByRole("button", { name: tt.zoomIn, exact: true });
      for (let step = 0; step < 20 && (await zoomIn.isEnabled()); step += 1) await zoomIn.click();
      await expect(zoomIn).toBeDisabled();
      const labels = content.locator("span");
      await expect(labels).toHaveCount(128);
      expect(
        await labels.evaluateAll((elements) =>
          elements.every((e) => {
            const box = e.getBoundingClientRect();
            const cell = e.parentElement.getBoundingClientRect();
            return box.width <= cell.width + 1 && getComputedStyle(e).textOverflow !== "ellipsis";
          })
        )
      ).toBe(true);
      const correlation = "0,80";
      await expect(content.locator(`[title="SYN000 / SYN001: ${correlation}"]`)).toHaveText(
        correlation
      );
    }
    await fit.click();
    await expect.poll(() => viewport.evaluate((e) => e.scrollLeft)).toBe(0);
    await expect(content).toHaveText(originalText);
    await page.screenshot({ path: testInfo.outputPath(`${id}-fit-390.png`) });
  }
  const table = page
    .getByRole("table")
    .filter({ has: page.getByRole("columnheader", { name: new RegExp(tt.avgCorrelation) }) });
  await table.scrollIntoViewIfNeeded();
  expect(
    await table.locator("th").evaluateAll((headers) =>
      headers.every((header) => {
        const button = header.querySelector("button");
        if (!button) return true;
        const label = header.querySelector("span > span").getBoundingClientRect();
        const icon = button.getBoundingClientRect();
        return Math.abs(label.y + label.height / 2 - icon.y - icon.height / 2) < 1;
      })
    )
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("headers-390.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(runs).toBe(1);
});

async function clickBranch(page, branch) {
  const minimumY = await page
    .getByRole("slider", { name: "Inspect clusters", exact: true })
    .evaluate(
      (element) =>
        element.closest('[data-testid="tab-action-banner"]').getBoundingClientRect().bottom + 16
    );
  const point = await branch.evaluate(async (element, minimumY) => {
    const box = element.getBBox();
    const point = element.ownerSVGElement.createSVGPoint();
    point.x = box.x + box.width / 4;
    point.y = box.y;
    let screen = point.matrixTransform(element.getScreenCTM());
    if (screen.y < minimumY) {
      let scroller = element.parentElement;
      while (scroller && !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      scroller.scrollTop -= minimumY - screen.y;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      screen = point.matrixTransform(element.getScreenCTM());
    }
    return {
      x: screen.x,
      y: screen.y,
      receivesPointer: document.elementFromPoint(screen.x, screen.y) === element,
    };
  }, minimumY);
  expect(point.receivesPointer).toBe(true);
  await page.mouse.click(point.x, point.y);
}

test("keeps cut controls visible and supports pinned branches and remembered detail names", async ({
  page,
}, testInfo) => {
  const result = exploreResultFixture();
  const fullName = "Synthetic AAA extended diversified investment fund name";
  result.names.AAA = fullName;
  let requests = 0;
  await page.route("**/api/cluster", (route) => {
    requests++;
    return route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "done", data: result })}\n`,
    });
  });
  await openExplore(page);
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const hero = page.getByTestId("tab-action-banner");
  const slider = hero.getByRole("slider", { name: "Inspect clusters", exact: true });
  await expect(slider).toHaveValue("2");
  const svg = page.locator('svg[aria-label="DENDROGRAM"]');
  const branch = svg.getByRole("button", { name: /Branch: 2 ETFs.*AAA, BBB/ });
  const other = svg.getByRole("button", { name: /Branch: 2 ETFs.*CCC, DDD/ });
  const names = page.getByRole("checkbox", { name: "Show ETF names", exact: true });
  const details = page.getByRole("region", { name: "CLUSTER DETAILS", exact: true });
  const groups = details.getByRole("button", { name: /Cluster [12]/ });

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.getByText("CLUSTER DETAILS", { exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    await expect(groups).toHaveCount(2);
    for (const group of await groups.all())
      await expect(group).toHaveAttribute("aria-expanded", "true");
    await names.check();
    const name = details.getByText(fullName, { exact: true });
    await expect(name).toBeVisible();
    const ellipsis = await name.evaluate((element) => ({
      clipped: element.scrollWidth > element.clientWidth,
      overflow: getComputedStyle(element).textOverflow,
      title: element.parentElement.title,
    }));
    expect(ellipsis).toEqual({ clipped: true, overflow: "ellipsis", title: fullName });

    const sliderBox = await slider.boundingBox();
    expect(sliderBox.y).toBeGreaterThanOrEqual(0);
    expect(sliderBox.y + sliderBox.height).toBeLessThan(1000);
    await slider.fill("3");
    await expect(
      page.getByRole("button", { name: "Highlight cluster 3", exact: true })
    ).toBeVisible();
    await hero.getByRole("button", { name: "Restore original cut", exact: true }).click();
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    await svg.scrollIntoViewIfNeeded();
    await clickBranch(page, branch);
    await expect(branch).toHaveAttribute("aria-pressed", "true");
    expect(await branch.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");
    await page.mouse.move(5, 5);
    await expect(
      page.getByRole("status").filter({ hasText: "Selected branch: 2 ETFs" })
    ).toBeVisible();
    await expect(svg.getByText("AAA", { exact: true })).toHaveAttribute("font-weight", "700");
    await page.getByText("CLUSTER DETAILS", { exact: true }).scrollIntoViewIfNeeded();
    await groups.last().hover();
    await expect(branch).toHaveAttribute("aria-pressed", "true");
    await expect(svg.getByText("CCC", { exact: true })).toHaveAttribute("font-weight", "400");
    await page.screenshot({ path: testInfo.outputPath(`explore-details-${width}.png`) });
    await svg.scrollIntoViewIfNeeded();
    await clickBranch(page, other);
    await expect(other).toHaveAttribute("aria-pressed", "true");
    await expect(branch).toHaveAttribute("aria-pressed", "false");
    await page.screenshot({ path: testInfo.outputPath(`explore-pinned-${width}.png`) });
    await clickBranch(page, other);
    await expect(other).toHaveAttribute("aria-pressed", "false");
    await clickBranch(page, branch);
    await page.getByText("CLUSTER SUMMARY", { exact: true }).click();
    await expect(branch).toHaveAttribute("aria-pressed", "false");
    await svg.scrollIntoViewIfNeeded();
    await branch.focus();
    await branch.press("Space");
    await expect(branch).toHaveAttribute("aria-pressed", "true");
    expect(await branch.evaluate((element) => getComputedStyle(element).stroke)).not.toBe(
      "rgba(0, 0, 0, 0)"
    );
    await page.keyboard.press("Escape");
    await expect(branch).toHaveAttribute("aria-pressed", "false");
    await page.getByText("CLUSTER DETAILS", { exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Collapse all", exact: true }).click();
    for (const group of await groups.all())
      await expect(group).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
  }
  await page.reload();
  await waitForAppReady(page);
  await expect(names).toBeChecked();
  await expect(branch).toHaveAttribute("aria-pressed", "false");
  expect(requests).toBe(1);
});

test("uses a quiet themed histogram hover while preserving the history-count tooltip", async ({
  page,
}) => {
  const tickers = Array.from({ length: 11 }, (_, i) => `SYN${i}`);
  const result = exploreResultFixture();
  delete result.cluster_cuts;
  const groups = [tickers.slice(0, 3), tickers.slice(3, 6), tickers.slice(6, 9), tickers.slice(9)];
  result.tickers = result.tickers_original_order = tickers;
  result.n_clusters = 4;
  result.cluster_labels = Object.fromEntries(
    groups.flatMap((members, i) => members.map((t) => [t, i + 1]))
  );
  result.clusters = groups.map((members, i) => ({
    id: i + 1,
    representative: members[0],
    tickers: members,
    categories: ["Synthetic"],
    avg_intra_corr: 0.6,
    avg_return: 0.06,
    avg_volatility: 0.15,
    stability: 0.9,
  }));
  result.categories = Object.fromEntries(tickers.map((t) => [t, "Synthetic"]));
  result.names = Object.fromEntries(tickers.map((t) => [t, `Synthetic ${t}`]));
  result.correlation_matrix = tickers.map((a) => tickers.map((b) => (a === b ? 1 : 0.6)));
  result.linkage_matrix = [
    [0, 1, 0.1, 2],
    [11, 2, 0.15, 3],
    [3, 4, 0.1, 2],
    [13, 5, 0.15, 3],
    [6, 7, 0.1, 2],
    [15, 8, 0.15, 3],
    [9, 10, 0.15, 2],
    [12, 14, 0.4, 6],
    [16, 17, 0.6, 5],
    [18, 19, 1, 11],
  ];
  delete result.stability;
  result.cluster_count_selection = {
    mode: "hierarchy_bootstrap",
    target: 4,
    actual: 4,
    selection_status: "elbow_selected",
    elbow_validation: {
      status: "selected",
      selected_k: 4,
      bootstrap_samples: 100,
      support_count: 90,
      support_rate: 0.9,
      support_confidence: 0.95,
      support_confidence_lower: 0.82,
      required_support_probability: 0.5,
      location_tolerance: 1,
      monte_carlo_standard_error: 0.03,
      candidate_counts: { 3: 20, 4: 50, 5: 20, none: 10 },
    },
  };
  result.hierarchy_diagnostic = {
    k_values: Array.from({ length: 10 }, (_, i) => i + 1),
    log_wk: [10, 7.2, 5.5, 4.8, 4.5, 4.3, 4.15, 4.05, 3.98, 3.92],
    elbow_diagnostic: {
      candidate_k: 4,
      strength: 0.5219298245614035,
      cap_stable: true,
      eligible_for_bootstrap: true,
      cap_audit: [
        { max_k: 8, candidate_k: 3, strength: 0.47058823529411764, location_agrees: true },
        { max_k: 10, candidate_k: 4, strength: 0.5219298245614035, location_agrees: true },
      ],
    },
  };
  await page.route("**/api/cluster", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "done", data: result })}\n`,
    })
  );
  await openExplore(page);
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const chart = page.getByRole("img", {
    name: "Cluster-count candidates across bootstrap histories.",
    exact: true,
  });
  await expect(chart).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  await chart.locator(".recharts-bar-rectangle").nth(1).hover();
  await expect(chart.locator(".recharts-tooltip-wrapper")).toContainText("Bootstrap histories");
  const themed = await chart.locator(".recharts-tooltip-cursor").getAttribute("fill");
  const expected = await page.evaluate(
    async () => (await import("/src/theme.js")).C.accent3 + "12"
  );
  expect(themed).toBe(expected);
});

for (const mode of ["fixed", "hierarchy_bootstrap"]) {
  test(`keeps original ${mode} evidence separate from an inspected cut`, async ({ page }) => {
    const original = exploreResultFixture();
    Object.assign(original, original.cluster_cuts[1]);
    original.cluster_count_selection = {
      mode,
      requested: 30,
      target: 2,
      actual: 1,
      clamped: mode === "fixed",
      selection_status: "inconclusive",
      elbow_validation: { status: "no_observed_elbow" },
    };
    await page.route("**/api/cluster", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/x-ndjson",
        body: `${JSON.stringify({ type: "done", data: original })}\n`,
      })
    );
    await openExplore(page);
    await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
    const slider = page.getByRole("slider", { name: "Inspect clusters", exact: true });
    await expect(slider).toHaveValue("2");
    await slider.focus();
    await slider.press("ArrowRight");
    await expect(slider).toHaveValue("3");
    await expect(
      page.getByRole("button", { name: "Highlight cluster 3", exact: true })
    ).toBeVisible();
    const notice =
      mode === "fixed"
        ? page.getByText(/Original run: requested 30 clusters;.*hierarchy produced 1/)
        : page.getByText(/Original run: Auto could not certify/);
    await notice.scrollIntoViewIfNeeded();
    await expect(notice).toBeVisible();
    if (mode !== "fixed")
      await expect(notice).toContainText("Its 1-cluster cut is not a certified optimum");
  });
}

test("inspects a fixed tree without rerunning, explains metrics, and restores a large full cache", async ({
  page,
}, testInfo) => {
  let requests = 0;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/cluster", (route) => {
    requests++;
    return route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "done", data: fixture })}\n`,
    });
  });
  await openExplore(page);
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const slider = page.getByRole("slider", { name: "Inspect clusters", exact: true });
  await expect(slider).toHaveValue("2");
  const svg = page.locator('svg[aria-label="DENDROGRAM"]');
  const originalLines = await svg
    .locator("line")
    .evaluateAll((lines) =>
      lines.map((line) => ["x1", "y1", "x2", "y2"].map((key) => line.getAttribute(key)))
    );
  const originalColors = await svg
    .locator("line")
    .evaluateAll((lines) => lines.map((line) => line.getAttribute("stroke")));
  await slider.focus();
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("3");
  await expect(
    page.getByRole("button", { name: "Highlight cluster 3", exact: true })
  ).toBeVisible();
  expect(
    await svg
      .locator("line")
      .evaluateAll((lines) =>
        lines.map((line) => ["x1", "y1", "x2", "y2"].map((key) => line.getAttribute(key)))
      )
  ).toEqual(originalLines);
  expect(
    await svg
      .locator("line")
      .evaluateAll((lines) => lines.map((line) => line.getAttribute("stroke")))
  ).not.toEqual(originalColors);
  await page
    .getByRole("button", { name: "Information: Mean pairwise correlation", exact: true })
    .hover();
  await expect(page.getByRole("tooltip")).toContainText("distinct ETF pairs in this group");
  await page.keyboard.press("Escape");
  const branch = svg.getByRole("button", { name: /Branch: 2 ETFs.*AAA, BBB/ });
  await branch.focus();
  await expect(svg.getByText("AAA", { exact: true })).toHaveAttribute("font-weight", "700");
  expect(await svg.locator('line[stroke-width="3"]').count()).toBeGreaterThan(0);
  await expect(page.getByRole("status").filter({ hasText: "Branch: 2 ETFs" })).toBeVisible();
  await branch.press("Escape");
  await expect(svg.locator('line[stroke-width="3"]')).toHaveCount(0);
  await slider.fill("1");
  await expect(page.getByText("One group: separation is undefined")).toBeVisible();
  await expect(page.getByRole("button", { name: "Highlight cluster 2", exact: true })).toHaveCount(
    0
  );
  await page.getByRole("button", { name: "Restore original cut", exact: true }).click();
  await expect(slider).toHaveValue("2");
  expect(requests).toBe(1);
  expect(JSON.stringify(fixture).length).toBeGreaterThan(384 * 1024);
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.status, KEY))
    .toBe("ready");
  expect(await page.evaluate((key) => localStorage.getItem(key).length, KEY)).toBeLessThan(200);
  await page.reload();
  await waitForAppReady(page);
  await expect(slider).toHaveValue("2");
  await expect(page.getByText("CO-ASSOCIATION MATRIX", { exact: true })).toBeVisible();
  const restored = await page.evaluate(async () =>
    (await import("/src/features/strategy/exploreResultCache.js")).readExploreCache()
  );
  expect(restored.cluster_cuts).toEqual(fixture.cluster_cuts);
  expect(restored.stability.co_association_matrix).toEqual(fixture.stability.co_association_matrix);
  expect(requests).toBe(1);
  await page.setViewportSize({ width: 390, height: 1000 });
  await slider.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("explore-390.png"), fullPage: true });
  await svg.scrollIntoViewIfNeeded();
  await branch.focus();
  await page.screenshot({
    path: testInfo.outputPath("explore-tree-390.png"),
    fullPage: true,
  });
  await branch.press("Escape");
  const correlationHelp = page.getByRole("button", {
    name: "Information: Mean pairwise correlation",
    exact: true,
  });
  await correlationHelp.scrollIntoViewIfNeeded();
  await page.keyboard.press("Escape");
  await correlationHelp.focus();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  await correlationHelp.press("Enter");
  const helpBox = await page.getByRole("tooltip").boundingBox();
  expect(helpBox.x).toBeGreaterThanOrEqual(8);
  expect(helpBox.x + helpBox.width).toBeLessThanOrEqual(390 - 8);
  await page.screenshot({
    path: testInfo.outputPath("explore-metrics-390.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test("cache preserves legacy reads, invalidates failed writes, and honors namespace reset", async ({
  page,
}) => {
  await page.goto("/");
  await waitForAppReady(page);
  const checks = await page.evaluate(
    async ({ fixture, key }) => {
      const { readExploreCache, writeExploreCache } =
        await import("/src/features/strategy/exploreResultCache.js");
      localStorage.setItem(key, JSON.stringify(fixture));
      const legacy = await readExploreCache();
      const unchanged = localStorage.getItem(key) === JSON.stringify(fixture);
      await writeExploreCache(fixture);
      const originalOpen = IDBFactory.prototype.open;
      IDBFactory.prototype.open = () => {
        throw new DOMException("Synthetic quota failure", "QuotaExceededError");
      };
      let rejected = false;
      try {
        await writeExploreCache({ ...fixture, elapsed_seconds: 123 });
      } catch {
        rejected = true;
      }
      IDBFactory.prototype.open = originalOpen;
      let failedRead = false;
      try {
        await readExploreCache();
      } catch {
        failedRead = true;
      }
      await writeExploreCache(fixture);
      localStorage.removeItem(key);
      const afterReset = await readExploreCache();
      await writeExploreCache(fixture);
      await writeExploreCache(null);
      const afterClear = await readExploreCache();
      return {
        legacyTarget: legacy.n_clusters,
        unchanged,
        rejected,
        failedRead,
        afterReset,
        afterClear,
      };
    },
    { fixture, key: KEY }
  );
  expect(checks).toEqual({
    legacyTarget: 2,
    unchanged: true,
    rejected: true,
    failedRead: true,
    afterReset: null,
    afterClear: null,
  });
});

test("a delayed old write cannot resurrect a cleared cache", async ({ page }) => {
  await page.goto("/");
  await waitForAppReady(page);
  const value = await page.evaluate(
    async ({ fixture, key }) => {
      const cache = await import("/src/features/strategy/exploreResultCache.js");
      const writing = cache.writeExploreCache(fixture);
      localStorage.removeItem(key);
      await writing;
      return cache.readExploreCache();
    },
    { fixture, key: KEY }
  );
  expect(value).toBeNull();
});

test("concurrent writers and clears retain only the last declared result", async ({ page }) => {
  await page.goto("/");
  await waitForAppReady(page);
  const outcome = await page.evaluate(async (fixture) => {
    const cache = await import("/src/features/strategy/exploreResultCache.js");
    await Promise.all([
      cache.writeExploreCache(fixture),
      cache.writeExploreCache({ ...fixture, elapsed_seconds: 321 }),
    ]);
    const latest = await cache.readExploreCache();
    await Promise.all([cache.writeExploreCache(fixture), cache.writeExploreCache(null)]);
    return { elapsed: latest.elapsed_seconds, cleared: await cache.readExploreCache() };
  }, fixture);
  expect(outcome).toEqual({ elapsed: 321, cleared: null });
});

async function holdCacheWrite(page) {
  await page.evaluate((value) => {
    window.exploreHeldWrite = import("/src/features/strategy/exploreResultCache.js").then(
      (cache) => {
        const original = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (...args) {
          IDBFactory.prototype.open = original;
          const request = original.apply(this, args);
          request.addEventListener(
            "success",
            (event) => {
              event.stopImmediatePropagation();
              window.releaseExploreWrite = () => request.onsuccess?.(event);
            },
            { once: true }
          );
          return request;
        };
        return cache.writeExploreCache(value);
      }
    );
  }, fixture);
  await expect.poll(() => page.evaluate(() => typeof window.releaseExploreWrite)).toBe("function");
}

async function hasPendingCacheRead(page) {
  return page.evaluate(async (key) => {
    const pointer = JSON.parse(localStorage.getItem(key));
    const probe = `meridian:test-cache-reader:${crypto.randomUUID()}`;
    return navigator.locks.request(probe, async () => {
      const locks = await navigator.locks.query();
      const clientId = locks.held.find((lock) => lock.name === probe).clientId;
      return locks.pending.some(
        (lock) =>
          lock.mode === "shared" &&
          lock.name === `meridian:explore-results:write:${pointer.revision}` &&
          lock.clientId === clientId
      );
    });
  }, KEY);
}

async function waitForPendingCacheRead(page) {
  await expect.poll(() => hasPendingCacheRead(page)).toBe(true);
}

test("another tab waits for an active save without a false failure warning", async ({
  page,
  context,
}) => {
  await openExplore(page);
  await holdCacheWrite(page);
  await waitForPendingCacheRead(page);
  const peer = await context.newPage();
  await peer.route("**/__cache-lock-probe", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Cache lock probe</title>",
    })
  );
  await peer.goto("/__cache-lock-probe");
  expect(await hasPendingCacheRead(peer)).toBe(false);
  await openExplore(peer);
  await waitForPendingCacheRead(peer);
  await expect(
    peer.getByRole("status").filter({ hasText: EN.common.exploreResultCacheIncompleteWarning })
  ).toHaveCount(0);
  await expect(
    peer.getByRole("status").filter({ hasText: EN.common.strategyResultCacheStorageWarning })
  ).toHaveCount(0);
  await page.evaluate(async () => {
    window.releaseExploreWrite();
    await window.exploreHeldWrite;
  });
  await expect(peer.getByRole("slider", { name: "Inspect clusters", exact: true })).toBeVisible();
  await expect(
    peer.getByRole("status").filter({ hasText: EN.common.exploreResultCacheIncompleteWarning })
  ).toHaveCount(0);
  await peer.close();
});

test("closing a writer reports an incomplete save and never restores the previous result", async ({
  page,
  context,
}) => {
  await page.route("**/api/cluster", (route) =>
    route.fulfill({
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "done", data: { ...fixture, elapsed_seconds: 123 } })}\n`,
    })
  );
  await openExplore(page);
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  await expect(page.getByRole("slider", { name: "Inspect clusters", exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.status, KEY))
    .toBe("ready");
  await holdCacheWrite(page);
  const peer = await context.newPage();
  await openExplore(peer);
  await waitForPendingCacheRead(peer);
  await page.close();
  await expect(
    peer.getByRole("status").filter({ hasText: EN.common.exploreResultCacheIncompleteWarning })
  ).toBeVisible();
  await expect(peer.getByRole("slider", { name: "Inspect clusters", exact: true })).toHaveCount(0);
  await peer.reload();
  await waitForAppReady(peer);
  await expect(
    peer.getByRole("status").filter({ hasText: EN.common.exploreResultCacheIncompleteWarning })
  ).toBeVisible();
  await expect(
    peer.getByRole("status").filter({ hasText: EN.common.strategyResultCacheStorageWarning })
  ).toHaveCount(0);
  await peer.close();
});

for (const problem of ["missing", "invalid"]) {
  test(`saved Explore ${problem} record has truthful read-error copy and preserves stored bytes`, async ({
    page,
  }) => {
    await page.route("**/api/cluster", (route) =>
      route.fulfill({
        contentType: "application/x-ndjson",
        body: `${JSON.stringify({ type: "done", data: fixture })}\n`,
      })
    );
    await openExplore(page);
    await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
    await expect
      .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.status, KEY))
      .toBe("ready");
    const pointer = await page.evaluate((key) => localStorage.getItem(key), KEY);
    await page.evaluate(
      ({ key, problem }) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open("meridian:explore-results", 1);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction("results", "readwrite");
            transaction.oncomplete = () => {
              db.close();
              resolve();
            };
            transaction.onerror = () => reject(transaction.error);
            const store = transaction.objectStore("results");
            if (problem === "missing") store.delete(key);
            else
              store.put(
                {
                  revision: JSON.parse(localStorage.getItem(key)).revision,
                  value: { invalid: true },
                },
                key
              );
          };
        }),
      { key: KEY, problem }
    );
    await page.reload();
    await waitForAppReady(page);
    for (const lang of ["en", "pt-BR"]) {
      if (lang === "pt-BR") {
        await page.getByRole("button", { name: "EN", exact: true }).click();
        await page.getByRole("button", { name: "PT", exact: true }).click();
      }
      const tt = lang === "pt-BR" ? PT_BR.common : EN.common;
      const message =
        problem === "missing"
          ? tt.exploreResultCacheUnreadableWarning
          : tt.exploreResultCacheInvalidWarning;
      const notice = page.getByRole("status").filter({ hasText: message });
      await expect(notice).toBeVisible();
      await expect(notice).not.toContainText(/in-memory|has been cleared|em memória|foi limpo/);
      await expect(page.getByRole("slider")).toHaveCount(0);
    }
    expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe(pointer);
    const stored = await page.evaluate(
      (key) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open("meridian:explore-results", 1);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const read = db.transaction("results", "readonly").objectStore("results").get(key);
            read.onerror = () => reject(read.error);
            read.onsuccess = () => {
              db.close();
              resolve(read.result);
            };
          };
        }),
      KEY
    );
    expect(stored).toEqual(
      problem === "missing"
        ? undefined
        : { revision: JSON.parse(pointer).revision, value: { invalid: true } }
    );
  });
}

test("dendrogram has one keyboard stop and arrow navigation without trapping Tab", async ({
  page,
}) => {
  await page.route("**/api/cluster", (route) =>
    route.fulfill({
      contentType: "application/x-ndjson",
      body: `${JSON.stringify({ type: "done", data: fixture })}\n`,
    })
  );
  await openExplore(page);
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const branches = page.locator(".explore-branch");
  await expect(page.locator('.explore-branch[tabindex="0"]')).toHaveCount(1);
  await branches.first().focus();
  await page.keyboard.press("ArrowUp");
  await expect(branches.last()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(branches.first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(branches.first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(branches.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(branches.first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(branches.last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(branches.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(branches.first()).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(branches.first()).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Tab");
  expect(await branches.evaluateAll((nodes) => nodes.includes(document.activeElement))).toBe(false);
  await page.keyboard.press("Shift+Tab");
  await expect(branches.first()).toBeFocused();
});
