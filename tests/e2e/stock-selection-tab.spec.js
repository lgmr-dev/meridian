import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import {
  F_SCORE_CRITERION_KEYS,
  SCREENING_ALGORITHM_VERSION,
  stockSelectionScreeningCacheIdentity,
} from "../../src/features/stockselection/stockSelectionContract.js";

const REQUEST_SHA = "a".repeat(64);

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
}

function bindResultProvenance(result) {
  const resultCanonical = JSON.stringify(canonicalize(result));
  return {
    ...result,
    result_provenance: {
      schema_version: 1,
      result_canonical: resultCanonical,
      result_sha256: createHash("sha256").update(resultCanonical).digest("hex"),
    },
  };
}

function successfulScreenFrames(payload) {
  const observedAt = new Date().toISOString();
  const semanticPayload = { ...payload };
  delete semanticPayload.request_id;
  const requestCanonical = JSON.stringify(canonicalize(semanticPayload));
  const requestSha = createHash("sha256").update(requestCanonical).digest("hex");
  const frame = (fields) => ({
    schema_version: 1,
    operation: "screen_stream",
    request_id: payload.request_id,
    request_sha256: requestSha,
    ...fields,
  });
  const frames = [
    {
      ...frame({ type: "started", fii_market_data: null }),
      request_canonical: requestCanonical,
    },
  ];
  payload.tickers.forEach((ticker, index) => {
    const score = 15 - index;
    const fBreakdown = Object.fromEntries(
      F_SCORE_CRITERION_KEYS.stock.map((criterion, criterionIndex) => [
        criterion,
        Number(criterionIndex < score),
      ])
    );
    frames.push(
      frame({
        type: "progress",
        ticker,
        current: index + 1,
        total: payload.tickers.length,
        cached: true,
      }),
      frame({
        type: "result",
        data: bindResultProvenance({
          ticker,
          name: `${ticker} synthetic fixture`,
          type: "stock",
          currency: ticker.endsWith(".SA") ? "BRL" : "USD",
          statement_currency: ticker.endsWith(".SA") ? "BRL" : "USD",
          price: 100 + index,
          f_score: score,
          f_score_max: 18,
          f_breakdown: fBreakdown,
          f_score_sma: 0.8 - index * 0.05,
          eps_momentum: 0.12 - index * 0.01,
          price_momentum: 0.18 - index * 0.01,
          warnings: [],
          cached_at: observedAt,
          cache_identity: stockSelectionScreeningCacheIdentity(
            { ticker, type: "stock" },
            semanticPayload,
            null
          ),
          data_provenance: {
            provider: "yfinance",
            ticker,
            denominations: {
              price_currency: ticker.endsWith(".SA") ? "BRL" : "USD",
              statement_currency: ticker.endsWith(".SA") ? "BRL" : "USD",
            },
            observations: Object.fromEntries(
              ["financials", "balance_sheet", "cashflow", "history"].map((key) => [
                key,
                {
                  source: "yfinance",
                  status: "observed",
                  sha256: REQUEST_SHA,
                  retrieved_at: observedAt,
                  as_of: observedAt,
                },
              ])
            ),
          },
        }),
      })
    );
  });
  frames.push(
    frame({
      type: "done",
      meta: { total: payload.tickers.length, cache_hits: payload.tickers.length, computed: 0 },
      elapsed_seconds: 0.01,
      fii_market_data: null,
    })
  );
  return frames;
}

function ndjson(frames) {
  return `${frames.map((frame) => JSON.stringify(frame)).join("\n")}\n`;
}

function successfulZeroGrowthValuation(payload) {
  const observedAt = new Date().toISOString();
  const semanticPayload = { ...payload };
  delete semanticPayload.request_id;
  const browserCanonical = JSON.stringify(canonicalize(semanticPayload));
  const requestCanonical = browserCanonical.replace(
    '"perpetual_growth_rate":0,',
    '"perpetual_growth_rate":0.0,'
  );
  if (requestCanonical === browserCanonical) {
    throw new Error("Synthetic valuation request did not contain zero perpetual growth.");
  }
  const requestSha = createHash("sha256").update(requestCanonical).digest("hex");
  return {
    request_id: payload.request_id,
    request_provenance: {
      schema_version: 1,
      operation: "valuation",
      request_id: payload.request_id,
      request_canonical: requestCanonical,
      request_sha256: requestSha,
    },
    results: payload.tickers.map((ticker, index) => ({
      ticker,
      name: `${ticker} synthetic ETF fixture`,
      type: "etf",
      model: "none",
      price: 100 + index,
      currency: ticker.endsWith(".SA") ? "BRL" : "USD",
      statement_currency: null,
      signal: "n/a",
      warnings: [],
      data_provenance: {
        provider: "yfinance",
        ticker,
        denominations: {
          price_currency: ticker.endsWith(".SA") ? "BRL" : "USD",
          statement_currency: null,
        },
        observations: {
          history: {
            source: "yfinance",
            sha256: REQUEST_SHA,
            retrieved_at: observedAt,
            as_of: observedAt,
          },
        },
      },
    })),
    market_data: { status: "not_required", fetched_at: null, provenance: {} },
    source_fetched_at: observedAt,
    algorithm_version: SCREENING_ALGORITHM_VERSION,
    elapsed_seconds: 0.01,
  };
}

async function openStockSelection(page) {
  await page.goto("/");
  await expect(page.getByText("Loading...", { exact: true })).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("button", { name: "STOCK SELECTION", exact: true }).click();
}

async function expectTypeFiltersBoundedAtMobileWidths(page) {
  const filters = page.locator(".stock-selection-type-filters").first();
  await expect(filters).toBeVisible();
  await expect(filters).toHaveCSS("overflow-x", "auto");
  for (const width of [320, 700]) {
    await page.setViewportSize({ width, height: 844 });
    const geometry = await page.locator(".stock-selection-layout").evaluate((layout) => {
      const content = layout.querySelector(".stock-selection-content");
      const strip = layout.querySelector(".stock-selection-type-filters");
      if (!content || !strip) throw new Error("Stock Selection type filters are missing");
      const contentRect = content.getBoundingClientRect();
      const stripRect = strip.getBoundingClientRect();
      return {
        layoutClientWidth: layout.clientWidth,
        layoutScrollWidth: layout.scrollWidth,
        contentLeft: contentRect.left,
        contentRight: contentRect.right,
        stripLeft: stripRect.left,
        stripRight: stripRect.right,
      };
    });
    expect(geometry.layoutScrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(
      geometry.layoutClientWidth + 1
    );
    expect(geometry.stripLeft, JSON.stringify(geometry)).toBeGreaterThanOrEqual(
      geometry.contentLeft - 1
    );
    expect(geometry.stripRight, JSON.stringify(geometry)).toBeLessThanOrEqual(
      geometry.contentRight + 1
    );
  }
}

test("blocks wrong-type persisted Stock Selection state until explicit repair", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify(0));
    localStorage.setItem("meridian:selectedSources", JSON.stringify({ source: "sp500" }));
  });

  await openStockSelection(page);
  await page.evaluate(() => {
    const key = "meridian:stockselection";
    const config = {
      watchlist: [{ ticker: "AAPL", model: "auto" }],
      starred: ["AAPL"],
      valuationSettings: null,
      qualitySettings: {},
    };
    const newValue = JSON.stringify(config);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  });

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Valuation settings are missing.");
  await expect(alert).toContainText("Saved Stock Selection mode is invalid.");
  await expect(alert).toContainText("Saved source selection is malformed.");
  await expect(
    page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true })
  ).toBeDisabled();
  expect(
    await page.evaluate(() => ({
      config: JSON.parse(localStorage.getItem("meridian:stockselection")),
      mode: JSON.parse(localStorage.getItem("meridian:stockSelectionMode")),
      sources: JSON.parse(localStorage.getItem("meridian:selectedSources")),
    }))
  ).toEqual({
    config: {
      watchlist: [{ ticker: "AAPL", model: "auto" }],
      starred: ["AAPL"],
      valuationSettings: null,
      qualitySettings: {},
    },
    mode: 0,
    sources: { source: "sp500" },
  });

  await page.getByRole("button", { name: "RESET SAVED STATE", exact: true }).click();

  await expect(
    page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true })
  ).toBeEnabled();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        config: JSON.parse(localStorage.getItem("meridian:stockselection")),
        mode: JSON.parse(localStorage.getItem("meridian:stockSelectionMode")),
        sources: JSON.parse(localStorage.getItem("meridian:selectedSources")),
      }))
    )
    .toMatchObject({
      config: {
        valuationSettings: {
          perpetualGrowth: 2,
          projectionYears: 5,
          brGrowthRate: 5,
          undervaluedBelow: 0.85,
          overvaluedAbove: 1.15,
        },
      },
      mode: "quality",
      sources: [],
    });
});

test("repairs malformed saved Valuation rows without crashing the tab", async ({ page }) => {
  const serialized = '{"market_data":{"status":"not_required","fetched_at":null,"provenance":{}}}';
  await page.addInitScript((savedResult) => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    localStorage.setItem("meridian:stockselection:result:valuation", savedResult);
  }, serialized);

  await openStockSelection(page);

  await expect(page.getByRole("alert")).toContainText("Results are not a list.");
  await expect(page.getByRole("button", { name: "▶ RUN VALUATION", exact: true })).toBeDisabled();
  expect(
    await page.evaluate(() => localStorage.getItem("meridian:stockselection:result:valuation"))
  ).toBe(serialized);

  await page.getByRole("button", { name: "RESET SAVED STATE", exact: true }).click();

  await expect(page.getByRole("button", { name: "▶ RUN VALUATION", exact: true })).toBeEnabled();
  expect(
    await page.evaluate(() => localStorage.getItem("meridian:stockselection:result:valuation"))
  ).toBe("null");
});

test("names the exact malformed saved Valuation request field once", async ({ page }) => {
  const saved = JSON.stringify({
    results: [],
    _request_payload: {
      tickers: ["AAPL"],
      model_overrides: {},
      data_source: "yfinance",
      scenarios_enabled: true,
      projection_years: "5",
      perpetual_growth_rate: 0.02,
      br_growth_rate: 0.05,
      undervalued_threshold: 0.85,
      overvalued_threshold: 1.15,
    },
  });
  await page.addInitScript((savedResult) => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    localStorage.setItem("meridian:stockselection:result:valuation", savedResult);
  }, saved);

  await openStockSelection(page);

  const alerts = page.getByRole("alert");
  await expect(alerts).toHaveCount(1);
  await expect(alerts).toHaveText(
    /Projection years.*projection_years.*expected an integer from 1 to 50\./
  );
  await expect(page.getByText("Valuation request parameters are malformed.")).toHaveCount(0);
  await expect(
    page.getByText("Repair the invalid saved Stock Selection state before running.")
  ).toHaveCount(0);
});

test("rejects a hash-valid saved Quality result that omits a selected ticker", async ({ page }) => {
  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();

  const savedBytes = await page.evaluate(() => {
    const canonicalize = (value) => {
      if (Array.isArray(value)) return value.map(canonicalize);
      if (value && typeof value === "object") {
        return Object.fromEntries(
          Object.keys(value)
            .filter((key) => value[key] !== undefined)
            .sort()
            .map((key) => [key, canonicalize(value[key])])
        );
      }
      return value;
    };
    const resultKey = "meridian:stockselection:result:quality";
    const configKey = "meridian:stockselection";
    const saved = JSON.parse(localStorage.getItem(resultKey));
    const config = JSON.parse(localStorage.getItem(configKey));
    const omitted = { ticker: "OMIT", model: "auto" };
    saved._selection_payload.watchlist = [...saved._selection_payload.watchlist, omitted];
    saved._selection_key = JSON.stringify(
      canonicalize({
        watchlist: saved._selection_payload.watchlist,
        sources: saved._selection_payload.sources,
        data_source: saved._selection_payload.dataSource,
        sma_periods: saved._selection_payload.smaPeriods,
      })
    );
    config.watchlist = [...config.watchlist, omitted];
    const serialized = JSON.stringify(saved);
    localStorage.setItem(resultKey, serialized);
    localStorage.setItem(configKey, JSON.stringify(config));
    return serialized;
  });

  await page.reload();
  await openStockSelection(page);

  await expect(page.getByRole("alert")).toContainText(
    "Saved quality fields “_selection_payload” and “_request_payload” must agree on tickers, provider, and analysis periods."
  );
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem("meridian:stockselection:result:quality"))
  ).toBe(savedBytes);
});

test("rejects a saved Quality result from an obsolete screening algorithm", async ({ page }) => {
  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();

  const savedBytes = await page.evaluate(() => {
    const resultKey = "meridian:stockselection:result:quality";
    const saved = JSON.parse(localStorage.getItem(resultKey));
    saved.results[0].cache_identity.algorithm_version = "obsolete";
    const serialized = JSON.stringify(saved);
    localStorage.setItem(resultKey, serialized);
    return serialized;
  });

  await page.reload();
  await openStockSelection(page);

  await expect(page.getByRole("alert")).toContainText("A quality result row is malformed.");
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem("meridian:stockselection:result:quality"))
  ).toBe(savedBytes);
});

test("automatically clears an intact saved Quality result from an obsolete algorithm", async ({
  page,
}) => {
  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();

  await page.evaluate(async () => {
    const resultKey = "meridian:stockselection:result:quality";
    const saved = JSON.parse(localStorage.getItem(resultKey));
    for (const row of saved.results) {
      if (row.error) continue;
      const canonicalRow = JSON.parse(row.result_provenance.result_canonical);
      row.cache_identity.algorithm_version = "stock-selection-obsolete";
      canonicalRow.cache_identity.algorithm_version = "stock-selection-obsolete";
      const resultCanonical = JSON.stringify(canonicalRow);
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(resultCanonical)
      );
      row.result_provenance.result_canonical = resultCanonical;
      row.result_provenance.result_sha256 = [...new Uint8Array(digest)]
        .map((value) => value.toString(16).padStart(2, "0"))
        .join("");
    }
    localStorage.setItem(resultKey, JSON.stringify(saved));
  });

  await page.reload();
  await openStockSelection(page);

  await expect(page.getByText("A quality result row is malformed.", { exact: true })).toHaveCount(
    0
  );
  await expect(
    page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true })
  ).toBeEnabled();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem("meridian:stockselection:result:quality"))
  ).toBeNull();
});

test("rejects a saved Quality rank input that no longer matches its server digest", async ({
  page,
}) => {
  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();

  const savedBytes = await page.evaluate(() => {
    const resultKey = "meridian:stockselection:result:quality";
    const saved = JSON.parse(localStorage.getItem(resultKey));
    saved.results[0].f_score_sma = 18;
    const serialized = JSON.stringify(saved);
    localStorage.setItem(resultKey, serialized);
    return serialized;
  });

  await page.reload();
  await openStockSelection(page);

  await expect(page.getByRole("alert")).toContainText("A quality result row is malformed.");
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem("meridian:stockselection:result:quality"))
  ).toBe(savedBytes);
});

test("rejects a saved Quality row with injected Valuation P/FV", async ({ page }) => {
  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();

  const savedBytes = await page.evaluate(() => {
    const resultKey = "meridian:stockselection:result:quality";
    const saved = JSON.parse(localStorage.getItem(resultKey));
    saved.results[0].p_fv = 0.01;
    const serialized = JSON.stringify(saved);
    localStorage.setItem(resultKey, serialized);
    return serialized;
  });

  await page.reload();
  await openStockSelection(page);

  await expect(page.getByRole("alert")).toContainText("A quality result row is malformed.");
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem("meridian:stockselection:result:quality"))
  ).toBe(savedBytes);
});

test("stacks Stock Selection controls above results on a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("meridian:sidebarWidth", JSON.stringify(500));
    localStorage.setItem("meridian:sidebarWidth:collapsed", JSON.stringify(true));
  });

  await openStockSelection(page);

  const sidebar = page.locator(".stock-selection-sidebar");
  const content = page.locator(".stock-selection-content");
  await expect(sidebar).toBeVisible();
  await expect(content).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "QUALITY", exact: true })).toBeVisible();
  await expect(content.getByText("F-Score", { exact: true })).toBeVisible();

  const geometry = await page.locator(".stock-selection-layout").evaluate((layout) => {
    const sidebarElement = layout.querySelector(".stock-selection-sidebar");
    const contentElement = layout.querySelector(".stock-selection-content");
    if (!sidebarElement || !contentElement)
      throw new Error("Stock Selection layout surfaces are missing");
    const sidebarRect = sidebarElement.getBoundingClientRect();
    const contentRect = contentElement.getBoundingClientRect();
    const layoutRect = layout.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      layoutLeft: layoutRect.left,
      layoutRight: layoutRect.right,
      sidebarLeft: sidebarRect.left,
      sidebarRight: sidebarRect.right,
      sidebarBottom: sidebarRect.bottom,
      contentLeft: contentRect.left,
      contentRight: contentRect.right,
      contentTop: contentRect.top,
    };
  });

  expect(geometry.layoutRight, JSON.stringify(geometry)).toBeLessThanOrEqual(
    geometry.viewportWidth
  );
  expect(geometry.sidebarLeft, JSON.stringify(geometry)).toBeGreaterThanOrEqual(
    geometry.layoutLeft
  );
  expect(geometry.sidebarRight, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.layoutRight);
  expect(geometry.contentLeft, JSON.stringify(geometry)).toBeGreaterThanOrEqual(
    geometry.layoutLeft
  );
  expect(geometry.contentRight, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.layoutRight);
  expect(geometry.contentTop, JSON.stringify(geometry)).toBeGreaterThanOrEqual(
    geometry.sidebarBottom - 1
  );
});

test("expands a persisted desktop sidebar with the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem("meridian:sidebarWidth:collapsed", JSON.stringify(true));
  });

  await openStockSelection(page);
  const expand = page.getByRole("button", { name: "Expand sidebar" });
  await expand.focus();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("button", { name: "QUALITY", exact: true })).toBeVisible();
});

test("resizes the Stock Selection sidebar with the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem("meridian:sidebarWidth", JSON.stringify(300));
  });

  await openStockSelection(page);
  const sidebar = page.locator(".stock-selection-sidebar");
  const separator = page.getByRole("separator", { name: "Resize sidebar" });
  await expect(separator).toHaveAttribute("aria-valuenow", "300");
  await separator.focus();
  await page.keyboard.press("ArrowRight");

  await expect(separator).toHaveAttribute("aria-valuenow", "308");
  await expect(sidebar).toHaveCSS("width", "308px");
});

test("blocks an invalid valuation threshold draft and submits the repaired visible pair", async ({
  page,
}) => {
  let submittedPayload = null;
  await page.route("**/api/valuation", async (route) => {
    submittedPayload = route.request().postDataJSON();
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ detail: "Synthetic valuation response intentionally unavailable." }),
    });
  });

  await openStockSelection(page);
  await page.getByRole("button", { name: "VALUATION", exact: true }).click();
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  const lower = page.getByLabel("Undervalued Below (P/FV)");
  const upper = page.getByLabel("Overvalued Above (P/FV)");
  const run = page.getByRole("button", { name: "▶ RUN VALUATION", exact: true });

  await lower.fill("1.2");
  await expect(run).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText(
    "Undervalued threshold must be lower than overvalued threshold."
  );
  expect(submittedPayload).toBeNull();

  await upper.fill("1.5");
  await expect(run).toBeEnabled();
  await run.click();
  await expect.poll(() => submittedPayload?.undervalued_threshold).toBe(1.2);
  expect(submittedPayload.overvalued_threshold).toBe(1.5);
});

test("accepts Python canonical request bytes for a zero-growth valuation", async ({ page }) => {
  let submittedPayload = null;
  let canonicalRequest = null;
  await page.route("**/api/valuation", async (route) => {
    submittedPayload = route.request().postDataJSON();
    const response = successfulZeroGrowthValuation(submittedPayload);
    canonicalRequest = response.request_provenance.request_canonical;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });

  await openStockSelection(page);
  await page.getByRole("button", { name: "VALUATION", exact: true }).click();
  await page.getByRole("button", { name: "SETTINGS", exact: true }).click();
  await page.getByLabel("Perpetual Growth Rate").fill("0");
  await page.getByRole("button", { name: "▶ RUN VALUATION", exact: true }).click();

  await expect.poll(() => submittedPayload?.perpetual_growth_rate).toBe(0);
  expect(canonicalRequest).toContain('"perpetual_growth_rate":0.0');
  const etfFilter = page.getByRole("button", { name: /^ETFs \(\d+\)$/ });
  await etfFilter.click();
  await expect(etfFilter).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "MSFT", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "PETR4.SA", exact: true })).toBeVisible();
  const identityColumns = await page
    .locator(".stock-selection-valuation-table th")
    .evaluateAll((headers) => headers.slice(0, 3).map((header) => header.dataset.column));
  expect(identityColumns).toEqual(["ticker", "name", "star"]);
  const identityPositioning = await page
    .locator(".stock-selection-valuation-table th")
    .evaluateAll((headers) =>
      Object.fromEntries(
        headers
          .slice(0, 3)
          .map((header) => [header.dataset.column, getComputedStyle(header).position])
      )
    );
  expect(identityPositioning).toEqual({ ticker: "sticky", name: "static", star: "static" });
  await expect(
    page.getByRole("button", { name: /Re-run the complete valuation cohort/ })
  ).toHaveCount(0);
  expect(await page.getByRole("alert").allTextContents()).toEqual([]);
  await expectTypeFiltersBoundedAtMobileWidths(page);
});

test("renders a synthetic exact cohort only after the terminal frame", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  let release;
  const released = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/screen-stream", async (route) => {
    const payload = route.request().postDataJSON();
    await released;
    await route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: ndjson(successfulScreenFrames(payload)),
    });
  });

  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  const content = page.locator(".stock-selection-content");
  const liveStatus = page.locator(".stock-selection-live-status");
  await expect(content).toHaveAttribute("aria-busy", "true");
  await expect(liveStatus).toHaveAttribute("aria-live", "polite");
  await expect(liveStatus).not.toBeEmpty();
  await expect(page.getByRole("button", { name: "CANCEL", exact: true }).first()).toBeVisible();
  await expect(page.locator(".stock-selection-pulse").first()).toHaveCSS("animation-name", "none");
  release();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "MSFT", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "PETR4.SA", exact: true })).toBeVisible();
  await expect(content).toHaveAttribute("aria-busy", "false");
  await expect(liveStatus).toBeEmpty();
  expect(await page.getByRole("alert").allTextContents()).toEqual([]);
  await expect(page.getByText("3 cached", { exact: true })).toBeVisible();

  const search = page.getByRole("textbox", { name: "Search ticker or name..." });
  await search.fill("NO-SYNTHETIC-MATCH");
  await expect(
    page.getByText("No results match the current filters.", { exact: true })
  ).toBeVisible();
  await search.fill("");
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();
  await expectTypeFiltersBoundedAtMobileWidths(page);
});

test("fails closed when a synthetic screening stream is truncated", async ({ page }) => {
  await page.route("**/api/screen-stream", async (route) => {
    const payload = route.request().postDataJSON();
    const frames = successfulScreenFrames(payload);
    frames.pop();
    await route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: ndjson(frames),
    });
  });

  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("terminal frame");
});

test("surfaces a synthetic row diagnostic without exposing provider text", async ({ page }) => {
  const diagnostic = "Screening inputs are unavailable. Diagnostic ID: abc123def456.";
  await page.route("**/api/screen-stream", async (route) => {
    const payload = route.request().postDataJSON();
    const frames = successfulScreenFrames(payload);
    const failed = frames.find((frame) => frame.type === "result" && frame.data?.ticker === "AAPL");
    failed.data = bindResultProvenance({
      ticker: "AAPL",
      name: "",
      type: "stock",
      warnings: [],
      error: diagnostic,
      diagnostic_id: "abc123def456",
      cached_at: new Date().toISOString(),
    });
    await route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: ndjson(frames),
    });
  });

  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("button", { name: diagnostic })).toBeVisible();
});

test("cancels an old stream before accepting a fresh synthetic cohort", async ({ page }) => {
  let requestCount = 0;
  let release;
  const released = new Promise((resolve) => {
    release = resolve;
  });
  let firstHeld;
  const firstRequestHeld = new Promise((resolve) => {
    firstHeld = resolve;
  });
  const abortedStreams = [];
  page.on("requestfailed", (request) => {
    if (request.url().includes("/api/screen-stream")) abortedStreams.push(request);
  });
  await page.route("**/api/screen-stream", async (route) => {
    requestCount += 1;
    const payload = route.request().postDataJSON();
    if (requestCount === 1) {
      firstHeld();
      await released;
    }
    await route
      .fulfill({
        status: 200,
        contentType: "application/x-ndjson",
        body: ndjson(successfulScreenFrames(payload)),
      })
      .catch(() => {});
  });

  await openStockSelection(page);
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await firstRequestHeld;
  await page.getByRole("button", { name: "CANCEL", exact: true }).first().click();
  await expect.poll(() => abortedStreams.length).toBe(1);
  await expect(
    page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true })
  ).toBeVisible();
  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();
  expect(requestCount).toBe(2);
  release();
});
