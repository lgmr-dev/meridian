import { expect, test } from "@playwright/test";

import { waitForAppReady } from "./appReady.js";

function terminalFrame(body) {
  const frames = body
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const terminal = frames.filter((frame) => ["done", "error"].includes(frame.type));
  expect(terminal).toHaveLength(1);
  expect(terminal[0].type).toBe("done");
  return terminal[0].data;
}

function dataNames(result) {
  return result.provenance.data.files.map(({ name }) => name);
}

test("runs Backtest, Optimize, and EUR Explore through the real API and engines", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const strategyRequests = [];
  page.on("request", (request) => {
    if (/\/api\/(backtest|optimize|cluster)$/.test(new URL(request.url()).pathname)) {
      strategyRequests.push({ url: request.url(), payload: request.postDataJSON() });
    }
  });

  await page.addInitScript(() => {
    if (globalThis.sessionStorage.getItem("meridian:e2e:strategy-live-initialized")) return;
    for (const key of [
      "meridian:portfolio:result:backtest",
      "meridian:portfolio:result:optimize",
      "meridian:portfolio:result:explore",
    ]) {
      globalThis.localStorage.removeItem(key);
    }
    globalThis.localStorage.setItem("meridian:portfolioMode", JSON.stringify("backtest"));
    globalThis.sessionStorage.setItem("meridian:e2e:strategy-live-initialized", "true");
  });

  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "STRATEGY", exact: true }).click();
  await expect(page.getByText("Portfolio Weights", { exact: true })).toBeVisible();
  await expect(page.getByRole("status", { name: "Gross exposure 100%" })).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "EFA weight" })).toHaveValue("0");
  await expect(page.getByText(/Weights must be finite/)).toHaveCount(0);
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  await page.getByRole("button", { name: "EUR", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Fixed fee per order" }).fill("2.5");

  const backtestResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith("/api/backtest") && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "▶ RUN BACKTEST", exact: true }).click();
  const backtestResponse = await backtestResponsePromise;
  const backtestBody = await backtestResponse.text();
  expect(backtestResponse.status(), backtestBody).toBe(200);
  const backtest = terminalFrame(backtestBody);
  expect(backtest.provenance.request.denomination).toBe("EUR");
  expect(backtest.provenance.request.transaction_cost_fixed).toBe(2.5);
  expect(backtest.transaction_cost_assumptions.fixed_per_order).toBe(2.5);
  expect(backtest.transaction_costs).toBeGreaterThan(0);
  expect(backtest.transaction_cost_minor_units).toBe(
    Object.values(backtest.transaction_cost_breakdown_minor_units).reduce(
      (sum, value) => sum + value,
      0
    )
  );
  expect(backtest.transaction_cost_minor_units).toBe(
    Object.values(backtest.transaction_cost_components_minor_units).reduce(
      (sum, value) => sum + value,
      0
    )
  );
  expect(backtest.provenance.request.weights.at(-1)).toEqual({ ticker: "EFA", weight: 0 });
  expect(backtest.provenance.effective_tickers).toEqual(["SPY", "AGG", "GLD"]);
  expect(dataNames(backtest)).toContain("inflation:HICP");
  expect(dataNames(backtest)).toContain("fx:USD_PER_EUR");
  expect(dataNames(backtest)).not.toContain("inflation:CPI");
  await expect(page.locator('[title="Denomination"]:visible')).toHaveText("EUR");
  await expect(page.getByText(/GROWTH OF €/)).toBeVisible();
  await expect(page.locator('[title*="€2.50/order"]').first()).toBeVisible();

  const monteCarloResponse = await page.request.post("/api/backtest", {
    data: {
      ...strategyRequests[0].payload,
      monte_carlo: true,
      n_mc_simulations: 2_501,
      mc_simulation_years: 1,
      mc_block_min: 6,
      mc_block_max: 6,
    },
  });
  const monteCarloFrames = (await monteCarloResponse.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const monteCarloProgress = monteCarloFrames.filter(
    (frame) => frame.type === "progress" && frame.phase === "montecarlo"
  );
  expect(monteCarloProgress[0].current).toBe(0);
  expect(monteCarloProgress.some((frame) => frame.current > 0 && frame.current < 2_501)).toBe(true);
  expect(monteCarloProgress.at(-1).current).toBe(2_501);
  expect(monteCarloFrames.at(-1).type).toBe("done");

  await page.getByRole("button", { name: "OPTIMIZE", exact: true }).click();
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Fixed fee per order" }).fill("3");
  const optimizeResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith("/api/optimize") && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "▶ RUN OPTIMIZER", exact: true }).click();
  const optimizeResponse = await optimizeResponsePromise;
  const optimizeBody = await optimizeResponse.text();
  expect(optimizeResponse.status(), optimizeBody).toBe(200);
  const optimize = terminalFrame(optimizeBody);
  expect(optimize.provenance.request.denomination).toBe("EUR");
  expect(optimize.provenance.request.transaction_cost_fixed).toBe(3);
  expect(optimize.transaction_cost_assumptions.fixed_per_order).toBe(3);
  expect(optimize.transaction_costs).toBeGreaterThan(0);
  expect(optimize.transaction_cost_minor_units).toBe(
    Object.values(optimize.transaction_cost_components_minor_units).reduce(
      (sum, value) => sum + value,
      0
    )
  );
  expect(optimize.converged).toBeGreaterThan(0);
  expect(dataNames(optimize)).toContain("inflation:HICP");
  expect(dataNames(optimize)).not.toContain("inflation:CPI");
  await expect(page.getByText("RECOMMENDED ALLOCATION", { exact: true })).toBeVisible();
  await expect(page.locator('[title*="€3.00/order"]').first()).toBeVisible();

  await page.getByRole("button", { name: "EXPLORE", exact: true }).click();
  const representativeChoice = page.getByRole("combobox", { name: "Representative selection" });
  await representativeChoice.selectOption("most_traded");
  await expect(representativeChoice).toHaveValue("most_traded");
  const exploreResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith("/api/cluster") && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const exploreResponse = await exploreResponsePromise;
  const exploreBody = await exploreResponse.text();
  expect(exploreResponse.status(), exploreBody).toBe(200);
  const explore = terminalFrame(exploreBody);
  expect(explore.denomination).toBe("EUR");
  expect(explore.provenance.request.representative_method).toBe("most_traded");
  expect(explore.history_months).toBeGreaterThanOrEqual(240);
  expect(explore.tickers_dropped).toContain("SCHD");
  expect(dataNames(explore)).toContain("fx:USD_PER_EUR");
  expect(dataNames(explore)).not.toContain("inflation:CPI");
  expect(dataNames(explore)).not.toContain("inflation:HICP");
  expect(explore.representative_selection).toMatchObject({
    method: "median_daily_dollar_volume",
    provider: "yfinance",
    window_sessions: 60,
    currency: "USD",
  });
  const sizes = explore.representative_selection.observations;
  expect(Object.keys(sizes).sort()).toEqual([...explore.tickers].sort());
  expect(Object.values(sizes).every((record) => record.status === "available")).toBe(true);
  await expect(page.getByText("CLUSTER SUMMARY", { exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Most traded/ })).toBeVisible();
  const cutSlider = page.getByRole("slider", { name: "Inspect clusters", exact: true });
  await expect(cutSlider).toHaveAttribute("max", String(Math.min(20, explore.tickers.length - 1)));
  for (const [target, cut] of Object.entries(explore.cluster_cuts)) {
    expect(cut.target).toBe(Number(target));
    expect(cut.n_clusters).toBe(new Set(Object.values(cut.cluster_labels)).size);
    expect(cut.clusters.flatMap((cluster) => cluster.tickers).sort()).toEqual(
      [...explore.tickers].sort()
    );
    for (const cluster of cut.clusters) {
      const expected = [...cluster.tickers].sort((a, b) => sizes[b].value - sizes[a].value)[0];
      expect(cluster.representative).toBe(expected);
    }
  }
  await cutSlider.fill("1");
  await expect(page.getByText("One group: separation is undefined", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Restore (original|auto-selected) cut/ }).click();
  await expect(cutSlider).toHaveValue(String(explore.cluster_count_selection.target));

  expect(strategyRequests.map(({ url }) => new URL(url).pathname)).toEqual([
    "/api/backtest",
    "/api/optimize",
    "/api/cluster",
  ]);
  expect(strategyRequests[0].payload.weights.at(-1)).toEqual({ ticker: "EFA", weight: 0 });
  expect(strategyRequests[0].payload.transaction_cost_fixed).toBe(2.5);
  expect(strategyRequests[1].payload.transaction_cost_fixed).toBe(3);
  expect(strategyRequests.every(({ payload }) => payload.denomination === "EUR")).toBe(true);

  const choiceSaved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/config/user-configs") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.configs?.["meridian:explore"]?.representativeMethod ===
        "correlation"
  );
  await representativeChoice.selectOption("correlation");
  await choiceSaved;
  await expect(
    page.getByRole("columnheader", { name: /Correlation representative/ })
  ).toBeVisible();
  const representativeTable = page.getByRole("table").filter({
    has: page.getByRole("columnheader", { name: /Correlation representative/ }),
  });
  for (const cluster of explore.clusters) {
    await expect(
      representativeTable.getByRole("row").nth(cluster.id).getByRole("cell").nth(1)
    ).toContainText(cluster.correlation_representative);
  }
  expect(strategyRequests).toHaveLength(3);
  const correlationResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/cluster") && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true }).click();
  const correlation = terminalFrame(await (await correlationResponse).text());
  expect(correlation.provenance.request.representative_method).toBe("correlation");
  expect(correlation.representative_selection).toBeUndefined();
  for (const key of [
    "linkage_matrix",
    "correlation_matrix",
    "cluster_labels",
    "silhouette_score",
    "n_clusters",
  ]) {
    expect(correlation[key]).toEqual(explore[key]);
  }
  const withoutRepresentative = (clusters) =>
    clusters.map((cluster) => {
      const summary = { ...cluster };
      delete summary.representative;
      return summary;
    });
  expect(withoutRepresentative(correlation.clusters)).toEqual(
    withoutRepresentative(explore.clusters)
  );
  for (const target of Object.keys(explore.cluster_cuts)) {
    expect(withoutRepresentative(correlation.cluster_cuts[target].clusters)).toEqual(
      withoutRepresentative(explore.cluster_cuts[target].clusters)
    );
  }
  await expect(
    page.getByRole("columnheader", { name: /Correlation representative/ })
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(globalThis.localStorage.getItem("meridian:portfolio:result:explore"))?.status
      )
    )
    .toBe("ready");
  await page.reload();
  await waitForAppReady(page);
  await expect(representativeChoice).toHaveValue("correlation");
  await expect(
    page.getByRole("columnheader", { name: /Correlation representative/ })
  ).toBeVisible();
  const choiceReset = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/config/user-configs") && response.request().method() === "POST"
  );
  await representativeChoice.selectOption("most_traded");
  await choiceReset;

  await page.getByRole("button", { name: "BACKTEST", exact: true }).click();
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  const backtestFeeReset = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/config/user-configs") && response.request().method() === "POST"
  );
  await page.getByRole("spinbutton", { name: "Fixed fee per order" }).fill("0");
  await backtestFeeReset;

  await page.getByRole("button", { name: "OPTIMIZE", exact: true }).click();
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  const optimizeFeeReset = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/config/user-configs") && response.request().method() === "POST"
  );
  await page.getByRole("spinbutton", { name: "Fixed fee per order" }).fill("0");
  await optimizeFeeReset;

  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  const denominationReset = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/config/user-configs") && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "USD", exact: true }).click();
  await denominationReset;
});
