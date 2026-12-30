import { expect, test } from "@playwright/test";

import { waitForAppReady } from "./appReady.js";

const provenance = { request_sha256: "abcdef1234567890" };

function ndjson(data) {
  return `${JSON.stringify({ type: "progress", phase: "simulate", current: 1, total: 1 })}\n${JSON.stringify({ type: "done", data })}\n`;
}

function backtestResult(denomination) {
  return {
    denomination,
    initial_amount: 100000,
    history_start: "2020-01",
    history_end: "2020-03",
    history_months: 3,
    elapsed_seconds: 0.1,
    provenance,
    stats: {
      cagr: 0.08,
      real_cagr: 0.06,
      std_dev: 0.1,
      sharpe: 0.8,
      sortino: null,
      max_drawdown: -0.02,
      max_dd_start: "2020-01",
      max_dd_end: "2020-02",
      calmar: 4,
      total_return: 0.0198,
      best_year: null,
      worst_year: null,
      net_contributions: 0,
    },
    dates: ["2020-01", "2020-02", "2020-03"],
    wealth_nominal: [101000, 100000, 101980],
    wealth_real: [100800, 99500, 101000],
    drawdown: [0, -0.0099, 0],
    annual_returns: [{ year: 2020, return: 0.0198, partial: true }],
    annual_income: [{ year: 2020, income: 100 }],
    comparisons: {},
    rolling: [],
    transaction_costs: 100,
    transaction_order_count: 2,
    transaction_cost_breakdown: { initial_purchases: 100 },
    transaction_cost_assumptions: {
      spread_pct: 0.001,
      fixed_per_order: 0,
      fixed_fee_denomination: denomination,
    },
  };
}

function optimizeResult(denomination) {
  return {
    ...backtestResult(denomination),
    denomination,
    objective: "hrp",
    hrp_kappa: 0,
    return_model: "historical",
    optimal_weights: {
      SPY: { weight: 0.6, median: 0.6, p10: 0.6, p90: 0.6 },
      AGG: { weight: 0.4, median: 0.4, p10: 0.4, p90: 0.4 },
    },
    converged: 1,
    n_bootstrap: 1,
    elapsed_seconds: 0.1,
    tickers: ["SPY", "AGG"],
    correlation_matrix: [
      [1, 0.2],
      [0.2, 1],
    ],
    cluster_order: [0, 1],
    provenance,
  };
}

function exploreResult(denomination) {
  return {
    denomination,
    tickers: ["SPY", "IVV", "AGG"],
    tickers_original_order: ["SPY", "IVV", "AGG"],
    tickers_dropped: [],
    n_clusters: 1,
    silhouette_score: 0,
    elapsed_seconds: 0.1,
    history_months: 120,
    history_start: "2016-01",
    history_end: "2025-12",
    clusters: [
      {
        id: 1,
        representative: "SPY",
        categories: ["US Large Cap"],
        tickers: ["SPY", "IVV", "AGG"],
        avg_intra_corr: 0.35,
        avg_return: 0.06,
        avg_volatility: 0.11,
      },
    ],
    correlation_matrix: [
      [1, 0.9, 0.1],
      [0.9, 1, 0.05],
      [0.1, 0.05, 1],
    ],
    linkage_matrix: [
      [0, 1, 0.2, 2],
      [2, 3, 0.8, 3],
    ],
    cluster_labels: { SPY: 1, IVV: 1, AGG: 1 },
    categories: { SPY: "US Large Cap", IVV: "US Large Cap", AGG: "US Govt Bonds" },
    names: { SPY: "Synthetic SPY", IVV: "Synthetic IVV", AGG: "Synthetic AGG" },
    cluster_count_selection: {
      mode: "hierarchy_bootstrap",
      requested: null,
      target: 1,
      actual: 1,
      clamped: false,
      selection_status: "inconclusive",
      selection_method: "hierarchy_elbow",
      elbow_validation: {
        status: "no_observed_elbow",
        selected_k: null,
        bootstrap_samples: 0,
        support_count: 0,
        support_rate: 0,
        support_confidence: 0.95,
        support_confidence_lower: 0,
        required_support_probability: 0.5,
        location_tolerance: 1,
        monte_carlo_standard_error: 0,
        candidate_counts: {},
      },
    },
    hierarchy_diagnostic: {
      k_values: [1, 2],
      log_wk: [1, 0.5],
      elbow_diagnostic: {
        candidate_k: null,
        strength: 0,
        cap_audit: [],
        cap_stable: false,
        eligible_for_bootstrap: false,
      },
    },
    gap_statistics: null,
    provenance,
  };
}

const relativeBox = (box, container) => ({
  x: box.x - container.x,
  y: box.y - container.y,
  width: box.width,
  height: box.height,
});

async function installDelayedStrategyRerun(page, { endpoint, mode, result, phases }) {
  await page.addInitScript(
    ({
      endpoint: endpointSuffix,
      mode: strategyMode,
      result: completedResult,
      phases: rerunPhases,
    }) => {
      for (const workflow of ["backtest", "optimize", "explore"]) {
        globalThis.localStorage.removeItem(`meridian:portfolio:result:${workflow}`);
      }
      globalThis.localStorage.setItem("meridian:portfolioMode", JSON.stringify(strategyMode));

      const nativeFetch = globalThis.fetch.bind(globalThis);
      const encoder = new TextEncoder();
      let runs = 0;
      globalThis.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (!url.endsWith(endpointSuffix)) return nativeFetch(input, init);

        runs += 1;
        const frames = runs === 1 ? [{ type: "done", data: completedResult }] : rerunPhases;
        const body = new ReadableStream({
          start(controller) {
            const send = (index) => {
              controller.enqueue(encoder.encode(`${JSON.stringify(frames[index])}\n`));
              if (index === frames.length - 1) {
                controller.close();
                return;
              }
              globalThis.__meridianReleaseFrame = () => send(index + 1);
            };
            send(0);
            init?.signal?.addEventListener(
              "abort",
              () => {
                globalThis.__meridianReleaseFrame = null;
                controller.error(new DOMException("Aborted", "AbortError"));
              },
              { once: true }
            );
          },
        });
        return Promise.resolve(
          new Response(body, {
            status: 200,
            headers: { "Content-Type": "application/x-ndjson" },
          })
        );
      };
    },
    { endpoint, mode, result, phases }
  );
}

async function assertFixedStrategyHero(
  page,
  { runLabel, resultMarker, stablePillLabels, phaseLabels, verifyResult }
) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "STRATEGY", exact: true }).click();
  const settingsButton = page.getByRole("button", { name: "SETTINGS", exact: true });
  if (await settingsButton.count()) await settingsButton.click();
  await page.getByRole("button", { name: "USD", exact: true }).click();

  const runButton = page.getByRole("button", { name: runLabel, exact: true });
  await runButton.click();
  await expect(page.getByText(resultMarker, { exact: true })).toBeVisible();
  if (verifyResult) await verifyResult();

  const hero = page.locator('[data-testid="tab-action-banner"]:visible');
  const assertAtCurrentViewport = async () => {
    const before = await hero.boundingBox();
    const baselinePills = await Promise.all(
      stablePillLabels.map((label) => hero.getByText(label, { exact: true }).boundingBox())
    );
    const baselinePrimary = await runButton.boundingBox();
    const baselineSecondary = await hero.getByRole("button", { name: "Clear" }).boundingBox();
    expect(before).not.toBeNull();
    expect(baselinePrimary).not.toBeNull();
    expect(baselineSecondary).not.toBeNull();
    for (const pill of baselinePills) expect(pill).not.toBeNull();

    const baselineRelativePills = baselinePills.map((box) => relativeBox(box, before));
    const baselineRelativePrimary = relativeBox(baselinePrimary, before);
    const baselineRelativeSecondary = relativeBox(baselineSecondary, before);
    await runButton.click();

    for (const label of phaseLabels) {
      await expect(hero.getByRole("button", { name: label, exact: true })).toBeVisible();
      const during = await hero.boundingBox();
      const duringPrimary = await hero.locator("button").first().boundingBox();
      const duringSecondary = await hero.getByRole("button", { name: /cancel/i }).boundingBox();
      const duringPills = await Promise.all(
        stablePillLabels.map((pillLabel) =>
          hero.getByText(pillLabel, { exact: true }).boundingBox()
        )
      );
      expect(during).not.toBeNull();
      expect(duringPrimary).not.toBeNull();
      expect(duringSecondary).not.toBeNull();
      for (const pill of duringPills) expect(pill).not.toBeNull();
      for (const pillLabel of stablePillLabels) {
        await expect(hero.getByText(pillLabel, { exact: true })).toBeInViewport();
      }
      expect({ width: during.width, height: during.height }).toEqual({
        width: before.width,
        height: before.height,
      });
      expect(relativeBox(duringPrimary, during)).toEqual(baselineRelativePrimary);
      expect(relativeBox(duringSecondary, during)).toEqual(baselineRelativeSecondary);
      expect(duringPills.map((box) => relativeBox(box, during))).toEqual(baselineRelativePills);
      const primaryMetrics = await hero
        .locator("button")
        .first()
        .evaluate((button) => ({
          clientWidth: button.clientWidth,
          scrollWidth: button.scrollWidth,
        }));
      expect(
        primaryMetrics.scrollWidth <= primaryMetrics.clientWidth,
        `${label} must fit inside the fixed primary action: ${JSON.stringify(primaryMetrics)}`
      ).toBe(true);
      await page.evaluate(() => globalThis.__meridianReleaseFrame());
    }
    await expect(runButton).toBeVisible();
  };

  await assertAtCurrentViewport();
  await page.setViewportSize({ width: 900, height: 600 });
  await assertAtCurrentViewport();
}

test("runs every Strategy workflow, retains stale results, and surfaces stream errors", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const requests = { backtest: [], optimize: [], cluster: [] };
  let backtestRuns = 0;

  await page.addInitScript(() => {
    globalThis.localStorage.removeItem("meridian:portfolio:result:backtest");
    globalThis.localStorage.removeItem("meridian:portfolio:result:optimize");
    globalThis.localStorage.removeItem("meridian:portfolio:result:explore");
    globalThis.localStorage.setItem("meridian:portfolioMode", JSON.stringify("backtest"));
  });

  await page.route("**/api/backtest", async (route) => {
    const payload = JSON.parse(route.request().postData() || "{}");
    requests.backtest.push(payload);
    backtestRuns += 1;
    const body =
      backtestRuns === 3
        ? `${JSON.stringify({ type: "error", detail: "Synthetic stream failure" })}\n`
        : ndjson(backtestResult(payload.denomination));
    await route.fulfill({ status: 200, contentType: "application/x-ndjson", body });
  });
  await page.route("**/api/optimize", async (route) => {
    const payload = JSON.parse(route.request().postData() || "{}");
    requests.optimize.push(payload);
    await route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: ndjson(optimizeResult(payload.denomination)),
    });
  });
  await page.route("**/api/cluster", async (route) => {
    const payload = JSON.parse(route.request().postData() || "{}");
    requests.cluster.push(payload);
    await route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: ndjson(exploreResult(payload.denomination)),
    });
  });

  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "STRATEGY", exact: true }).click();
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Fixed fee per order" }).fill("0");
  await page.getByRole("button", { name: "USD", exact: true }).click();
  await page.getByRole("button", { name: "USD", exact: true }).click();
  await page.getByRole("button", { name: "PORTFOLIO", exact: true }).click();

  const backtestRun = page.getByRole("button", { name: "▶ RUN BACKTEST", exact: true });
  const backtestAmount = page.getByRole("spinbutton", { name: "Initial Amount", exact: true });
  await backtestAmount.fill("");
  await expect(backtestRun).toBeDisabled();
  await expect(page.getByText(/Fix invalid Strategy inputs before running\./)).toBeVisible();
  expect(requests.backtest).toHaveLength(0);
  await backtestAmount.fill("600000");
  await expect(backtestRun).toBeEnabled();

  await backtestRun.click();
  await expect(page.getByText("GROWTH OF $100.0K", { exact: true })).toBeVisible();
  await expect(page.getByText("RUN abcdef12", { exact: true })).toBeVisible();
  await expect(page.locator('[title="Denomination"]:visible')).toHaveText("USD");
  await expect(page.getByText("CPI", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  const backtestStartYear = page.getByRole("textbox", { name: "Start Year", exact: true });
  await backtestStartYear.fill("-");
  await expect(backtestStartYear).toHaveValue("-");
  await expect(backtestStartYear).toHaveAttribute("aria-invalid", "true");
  await expect(backtestRun).toBeDisabled();
  await backtestStartYear.fill("");
  await expect(backtestStartYear).toHaveAttribute("aria-invalid", "false");
  await expect(backtestRun).toBeEnabled();
  await expect(page.getByRole("spinbutton", { name: "Spread / slippage" })).toHaveValue("0.1");
  await expect(page.getByRole("spinbutton", { name: "Fixed fee per order" })).toHaveValue("0");
  await expect(page.getByText("Transaction Costs", { exact: true })).toBeVisible();
  const backtestLeverageToggle = page.getByRole("checkbox", { name: "Enable Leverage" });
  if (await backtestLeverageToggle.isChecked()) await backtestLeverageToggle.click();
  await backtestLeverageToggle.click();
  const backtestLeverageWarning = page.getByRole("group", { name: "LEVERAGE MODE" });
  await expect(backtestLeverageWarning).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "EUR", exact: true }).click();
  await expect(page.getByRole("button", { name: "EUR", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(page.getByText("GROWTH OF $100.0K", { exact: true })).toBeVisible();
  const staleBacktest = page.getByRole("status", {
    name: "Settings changed. Run again to update.",
  });
  await expect(staleBacktest).toBeVisible();
  await staleBacktest.hover();
  await expect(page.getByRole("tooltip")).toContainText("Settings changed. Run again to update.");

  await page.getByRole("button", { name: "▶ RUN BACKTEST", exact: true }).click();
  await expect(page.getByText("GROWTH OF €100.0K", { exact: true })).toBeVisible();
  await expect(page.locator('[title="Denomination"]:visible')).toHaveText("EUR");
  await expect(page.getByText("HICP", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("status", { name: "Settings changed. Run again to update." })
  ).toHaveCount(0);

  await page.getByRole("button", { name: "▶ RUN BACKTEST", exact: true }).click();
  await expect(page.getByText("Synthetic stream failure", { exact: false })).toBeVisible();
  await expect(page.getByText("GROWTH OF €100.0K", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "OPTIMIZE", exact: true }).click();
  const optimizeRun = page.getByRole("button", { name: "▶ RUN OPTIMIZER", exact: true });
  await page.getByRole("button", { name: "EVALUATION", exact: true }).click();
  const optimizeStartYear = page.getByRole("textbox", { name: "Start Year", exact: true });
  await optimizeStartYear.fill("-");
  await expect(optimizeStartYear).toHaveValue("-");
  await expect(optimizeStartYear).toHaveAttribute("aria-invalid", "true");
  await expect(optimizeRun).toBeDisabled();
  await optimizeStartYear.fill("");
  await expect(optimizeStartYear).toHaveAttribute("aria-invalid", "false");
  const optimizeAmount = page.getByRole("spinbutton", { name: "Initial Amount", exact: true });
  await optimizeAmount.fill("");
  await expect(optimizeRun).toBeDisabled();
  await optimizeAmount.fill("600000");
  await expect(optimizeRun).toBeEnabled();
  await expect(page.getByRole("spinbutton", { name: "Spread / slippage" })).toHaveCount(0);
  await expect(page.getByRole("spinbutton", { name: "Fixed fee per order" })).toHaveCount(0);
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Fixed fee per order" }).fill("0");
  await expect(page.getByText("Transaction Costs", { exact: true })).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "Spread / slippage" })).toHaveValue("0.1");
  await expect(page.getByRole("spinbutton", { name: "Fixed fee per order" })).toHaveValue("0");
  await optimizeRun.click();
  await expect(page.getByText("RECOMMENDED ALLOCATION", { exact: true })).toBeVisible();
  await expect(page.getByText("Deterministic", { exact: true })).toBeVisible();
  const correlationPlot = page.getByTestId("correlation-matrix-plot");
  await expect(correlationPlot).toBeVisible();
  const stretchedMatrix = await correlationPlot.evaluate((element) => {
    const plot = element.getBoundingClientRect();
    const viewport = element.parentElement.getBoundingClientRect();
    return {
      left: Math.abs(plot.left - viewport.left),
      width: Math.abs(plot.width - viewport.width),
    };
  });
  expect(stretchedMatrix.left).toBeLessThan(1);
  expect(stretchedMatrix.width).toBeLessThan(1);
  await expect(page.getByText("60.0%", { exact: true })).toBeVisible();
  await expect(page.getByText("Costs €100 · 0.40%/yr · 2 orders", { exact: true })).toBeVisible();
  const optimizeFixedFee = page.getByRole("spinbutton", { name: "Fixed fee per order" });
  await optimizeFixedFee.fill("1");
  await expect(page.getByText("RECOMMENDED ALLOCATION", { exact: true })).toBeVisible();
  const staleOptimize = page.getByRole("status", {
    name: "Settings changed. Run again to update.",
  });
  await expect(staleOptimize).toBeVisible();
  await optimizeFixedFee.fill("0");
  await expect(staleOptimize).toHaveCount(0);
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  const optimizeLeverageToggle = page.getByRole("checkbox", { name: "Enable Leverage" });
  if (await optimizeLeverageToggle.isChecked()) await optimizeLeverageToggle.click();
  await optimizeLeverageToggle.click();
  const optimizeLeverageWarning = page.getByRole("group", { name: "LEVERAGE MODE" });
  await expect(optimizeLeverageWarning).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "EXPLORE", exact: true }).click();
  await expect(page.getByRole("button", { name: "EUR", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  const exploreRun = page.getByRole("button", { name: "▶ RUN CLUSTERING", exact: true });
  const minHistory = page.getByRole("spinbutton", { name: "Min History (years)", exact: true });
  await minHistory.fill("");
  await expect(exploreRun).toBeDisabled();
  await minHistory.fill("20");
  await expect(exploreRun).toBeEnabled();
  await exploreRun.click();
  await expect(page.getByText("CLUSTER SUMMARY", { exact: true })).toBeVisible();
  await expect(page.getByText("Auto-clustering", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Information: ETF universe", exact: true })
  ).toBeVisible();
  await expect(page.getByText("3 / 3", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("status", { name: "Automatic cluster count is inconclusive" })
  ).toContainText("No positive observed elbow");
  await expect(
    page.getByRole("button", { name: "Information: Clusters shown", exact: true })
  ).toBeVisible();
  const hierarchyDiagnostic = page.getByRole("status", {
    name: "HIERARCHY MONTE CARLO VALIDATION",
  });
  await expect(hierarchyDiagnostic).toBeVisible();
  const desktopBox = await hierarchyDiagnostic.boundingBox();
  expect(desktopBox).not.toBeNull();
  expect(desktopBox.x).toBeGreaterThanOrEqual(0);
  expect(desktopBox.x + desktopBox.width).toBeLessThanOrEqual(1280);

  await page.setViewportSize({ width: 900, height: 600 });
  await expect(
    page.getByRole("status", { name: "Automatic cluster count is inconclusive" })
  ).toBeVisible();
  await expect(hierarchyDiagnostic).toBeVisible();
  const minimumWindowBox = await hierarchyDiagnostic.boundingBox();
  expect(minimumWindowBox).not.toBeNull();
  expect(minimumWindowBox.x).toBeGreaterThanOrEqual(0);
  expect(minimumWindowBox.x + minimumWindowBox.width).toBeLessThanOrEqual(900);

  expect(requests.backtest.map((payload) => payload.denomination)).toEqual(["USD", "EUR", "EUR"]);
  expect(requests.optimize).toHaveLength(1);
  expect(requests.optimize[0].denomination).toBe("EUR");
  expect(requests.cluster).toHaveLength(1);
  expect(requests.cluster[0].denomination).toBe("EUR");
  expect(JSON.stringify(requests.cluster[0])).not.toContain("__none__");
});

test("keeps the Backtest hero geometry fixed throughout a rerun", async ({ page }) => {
  test.setTimeout(60_000);

  const completedResult = {
    ...backtestResult("USD"),
    elapsed_seconds: 101.89,
    mc_result: {
      n_simulations: 5000,
      simulation_months: 12,
      percentiles: {
        p5: [600000],
        p10: [600000],
        p25: [600000],
        p50: [600000],
        p75: [600000],
        p90: [600000],
        p95: [600000],
      },
      sample_paths: [],
      sample_path_months: [],
    },
  };
  const phases = [
    { type: "progress", phase: "download", current: 11, total: 11, ticker: "SPY" },
    { type: "progress", phase: "simulate", current: 0, total: 1 },
    { type: "progress", phase: "montecarlo", current: 300, total: 5000 },
    { type: "progress", phase: "ratestress", current: 0, total: 1 },
    { type: "done", data: completedResult },
  ];

  await installDelayedStrategyRerun(page, {
    endpoint: "/api/backtest",
    mode: "backtest",
    result: completedResult,
    phases,
  });
  await assertFixedStrategyHero(page, {
    runLabel: "▶ RUN BACKTEST",
    resultMarker: "GROWTH OF $100.0K",
    stablePillLabels: ["USD", "5,000 sims", "101.89s", "CPI"],
    phaseLabels: ["Loading SPY (11/11)", "Backtesting", "Simulation (300/5,000)", "Stress testing"],
  });
});

test("keeps the Optimize hero geometry fixed throughout a rerun", async ({ page }) => {
  test.setTimeout(60_000);

  const correlationTickers = [
    "SPY",
    "EFA",
    "GLD",
    "TIP",
    "EEM",
    "IEF",
    "TLT",
    "VTI",
    "IWN",
    "AGG",
    "DBC",
  ];
  const correlationMatrix = correlationTickers.map((_, row) =>
    correlationTickers.map((__, column) =>
      row === column ? 1 : Math.max(-0.2, 0.85 - Math.abs(row - column) * 0.11)
    )
  );
  const completedResult = {
    ...optimizeResult("USD"),
    objective: "kelly",
    n_bootstrap: 5000,
    elapsed_seconds: 101.89,
    tickers: correlationTickers,
    correlation_matrix: correlationMatrix,
    cluster_order: correlationTickers.map((_, index) => index),
    projection: {
      n_simulations: 5000,
      projection_months: 12,
      ruin_rate: 0,
      percentiles: {
        p5: [600000],
        p10: [600000],
        p25: [600000],
        p50: [600000],
        p75: [600000],
        p90: [600000],
        p95: [600000],
      },
      sample_paths: [],
      sample_path_months: [],
    },
  };

  const phases = [
    { type: "progress", phase: "download", current: 11, total: 11, ticker: "SPY" },
    {
      type: "progress",
      phase: "optimize",
      current: 300,
      total: 5000,
      detail: "Bootstrap Kelly",
    },
    { type: "progress", phase: "frontier", current: 0, total: 1 },
    { type: "progress", phase: "backtest", current: 0, total: 1 },
    { type: "progress", phase: "projection", current: 0, total: 1 },
    { type: "done", data: completedResult },
  ];

  await installDelayedStrategyRerun(page, {
    endpoint: "/api/optimize",
    mode: "optimize",
    result: completedResult,
    phases,
  });
  await assertFixedStrategyHero(page, {
    runLabel: "▶ RUN OPTIMIZER",
    resultMarker: "RECOMMENDED ALLOCATION",
    stablePillLabels: ["USD", "5,000 sims", "101.89s", "CPI", "Bootstrap", "Max Kelly"],
    phaseLabels: [
      "Loading SPY (11/11)",
      "Bootstrap (300/5,000)",
      "Building frontier",
      "Backtesting",
      "Projecting",
    ],
    verifyResult: async () => {
      const matrixPlot = page.getByTestId("correlation-matrix-plot");
      const matrixScroll = page.getByTestId("correlation-matrix-scroll");
      const matrixGeometry = await Promise.all([
        matrixPlot.boundingBox(),
        matrixScroll.boundingBox(),
      ]);
      expect(matrixGeometry[0]).not.toBeNull();
      expect(matrixGeometry[1]).not.toBeNull();
      expect(Math.abs(matrixGeometry[0].x - matrixGeometry[1].x)).toBeLessThan(1);
      expect(Math.abs(matrixGeometry[0].width - matrixGeometry[1].width)).toBeLessThan(1);
    },
  });
});

test("keeps the Explore hero geometry fixed throughout a rerun", async ({ page }) => {
  test.setTimeout(60_000);

  const completedResult = {
    ...exploreResult("USD"),
    elapsed_seconds: 101.89,
    stability: { n_bootstrap: 2000 },
  };
  const phases = [
    { type: "progress", phase: "download", current: 11, total: 11, ticker: "SPY" },
    { type: "progress", phase: "download_done", current: 11, total: 11 },
    { type: "progress", phase: "filtering", current: 0, total: 1 },
    { type: "progress", phase: "hierarchy_bootstrap", current: 300, total: 2000 },
    { type: "progress", phase: "stability", current: 300, total: 2000 },
    { type: "progress", phase: "clustering", current: 0, total: 1 },
    { type: "done", data: completedResult },
  ];

  await installDelayedStrategyRerun(page, {
    endpoint: "/api/cluster",
    mode: "explore",
    result: completedResult,
    phases,
  });
  await assertFixedStrategyHero(page, {
    runLabel: "▶ RUN CLUSTERING",
    resultMarker: "CLUSTER SUMMARY",
    stablePillLabels: ["USD", "Auto-clustering", "2,000 histories", "101.9s"],
    phaseLabels: [
      "Loading SPY (11/11)",
      "Data ready",
      "Loading histories",
      "Hierarchy (300/2,000)",
      "Stability (300/2,000)",
      "Clustering",
    ],
  });
});

test("names the data window, marks an outdated result, and keeps the hero fixed when it reruns", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const completedResult = { ...backtestResult("USD"), elapsed_seconds: 101.89 };
  const rerunPhases = [
    { type: "progress", phase: "download", current: 3, total: 3, ticker: "SPY" },
    { type: "progress", phase: "simulate", current: 0, total: 1 },
    { type: "done", data: completedResult },
  ];
  await page.addInitScript(
    ({ result, phases }) => {
      const runsKey = "meridian:e2e:outdated-window-runs";
      if (globalThis.sessionStorage.getItem(runsKey) == null) {
        for (const workflow of ["backtest", "optimize", "explore"]) {
          globalThis.localStorage.removeItem(`meridian:portfolio:result:${workflow}`);
        }
        globalThis.localStorage.setItem("meridian:portfolioMode", JSON.stringify("backtest"));
        globalThis.sessionStorage.setItem(runsKey, "0");
      }
      const nativeFetch = globalThis.fetch.bind(globalThis);
      const encoder = new TextEncoder();
      globalThis.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (!url.endsWith("/api/backtest")) return nativeFetch(input, init);
        const runs = Number(globalThis.sessionStorage.getItem(runsKey)) + 1;
        globalThis.sessionStorage.setItem(runsKey, String(runs));
        const frames = runs === 1 ? [{ type: "done", data: result }] : phases;
        const body = new ReadableStream({
          start(controller) {
            const send = (index) => {
              controller.enqueue(encoder.encode(`${JSON.stringify(frames[index])}\n`));
              if (index === frames.length - 1) {
                controller.close();
                return;
              }
              globalThis.__meridianReleaseFrame = () => send(index + 1);
            };
            send(0);
            init?.signal?.addEventListener(
              "abort",
              () => {
                globalThis.__meridianReleaseFrame = null;
                controller.error(new DOMException("Aborted", "AbortError"));
              },
              { once: true }
            );
          },
        });
        return Promise.resolve(
          new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } })
        );
      };
    },
    { result: completedResult, phases: rerunPhases }
  );

  const openBacktest = async () => {
    await page.goto("/");
    await waitForAppReady(page);
    await page.getByRole("button", { name: "STRATEGY", exact: true }).click();
  };
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBacktest();
  const settingsButton = page.getByRole("button", { name: "SETTINGS", exact: true });
  if (await settingsButton.count()) await settingsButton.click();
  await page.getByRole("button", { name: "USD", exact: true }).click();
  const runButton = page.getByRole("button", { name: "▶ RUN BACKTEST", exact: true });
  await runButton.click();
  await expect(page.getByText("GROWTH OF $100.0K", { exact: true })).toBeVisible();

  const hero = page.locator('[data-testid="tab-action-banner"]:visible');
  const note = page.locator('[data-testid="data-window-note"]:visible');
  const outdated = note.getByRole("status");
  await expect(note).toHaveText(/^Data window.*Jan 2020 – Mar 2020\s*3 months$/);
  await expect(outdated).toHaveCount(0);

  const pillLabels = ["USD", "101.89s", "CPI"];
  const geometry = async () => {
    const box = await hero.boundingBox();
    const primary = await hero.locator("button").first().boundingBox();
    const pills = await Promise.all(
      pillLabels.map((label) => hero.getByText(label, { exact: true }).boundingBox())
    );
    return {
      size: { width: box.width, height: box.height },
      primary: relativeBox(primary, box),
      pills: pills.map((pill) => relativeBox(pill, box)),
    };
  };

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 900, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => {
      const key = "meridian:portfolio:result:backtest";
      const saved = JSON.parse(globalThis.localStorage.getItem(key));
      saved._completed_at = "2020-04-15T12:00:00.000Z";
      globalThis.localStorage.setItem(key, JSON.stringify(saved));
    });
    await openBacktest();
    await expect(page.getByText("GROWTH OF $100.0K", { exact: true })).toBeVisible();
    await expect(outdated).toHaveText(
      "⚠ Outdated. Ran on Apr 15, 2020. Newer completed months may be available. Run again to update."
    );
    const before = await geometry();

    await runButton.click();
    for (const phaseLabel of ["Loading SPY (3/3)", "Backtesting"]) {
      await expect(hero.getByRole("button", { name: phaseLabel, exact: true })).toBeVisible();
      await expect(outdated).toBeVisible();
      expect(await geometry()).toEqual(before);
      await page.evaluate(() => globalThis.__meridianReleaseFrame());
    }
    await expect(runButton).toBeVisible();
    await expect(outdated).toHaveCount(0);
    expect(await geometry()).toEqual(before);
  }
});
