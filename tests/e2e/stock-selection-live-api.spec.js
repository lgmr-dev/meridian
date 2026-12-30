import { expect, test } from "@playwright/test";

async function openStockSelection(page, tabName = "STOCK SELECTION") {
  await page.goto("/");
  await expect(page.getByText("Loading...", { exact: true })).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("button", { name: tabName, exact: true }).click();
}

test("runs a synthetic Stock Selection cohort through Vite and FastAPI", async ({ page }) => {
  await openStockSelection(page);
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes("/api/screen-stream") && response.request().method() === "POST"
  );

  await page.getByRole("button", { name: "▶ RUN QUALITY SCREEN", exact: true }).click();
  const response = await responsePromise;

  expect(response.status()).toBe(200);
  await expect(page.getByRole("cell", { name: "AAPL", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "MSFT", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "PETR4.SA", exact: true })).toBeVisible();
  await expect(page.getByText("3 cached", { exact: true })).toBeVisible();
  expect(await page.getByRole("alert").allTextContents()).toEqual([]);
});

test("formats the Quality table in the application language", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("meridian:lang", "pt-BR"));
  await openStockSelection(page, "SELEÇÃO DE AÇÕES");

  await page.getByRole("button", { name: "▶ FILTRAR QUALIDADE", exact: true }).click();

  const aapl = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "AAPL" }) });
  await expect(aapl.getByRole("cell", { name: "USD 101,00", exact: true })).toBeVisible();
  const petr = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "PETR4.SA" }) });
  await expect(petr.getByRole("cell", { name: "BRL 38,00", exact: true })).toBeVisible();
});

test("the live Stock Selection API rejects malformed ticker input", async ({ page }) => {
  await page.goto("/");

  const result = await page.evaluate(async () => {
    const response = await fetch("/api/screen", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tickers: ["../../private"] }),
    });
    return { status: response.status, body: await response.text() };
  });

  expect(result.status).toBe(422);
  expect(result.body).not.toContain("Traceback");
  expect(result.body).not.toContain("/Users/");
});

test("the live API binds FII manager membership to the current repository artifact", async ({
  page,
}) => {
  await page.goto("/");

  const result = await page.evaluate(async () => {
    const canonicalize = (value) => {
      if (Array.isArray(value)) return value.map(canonicalize);
      if (value && typeof value === "object") {
        return Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonicalize(value[key])])
        );
      }
      return value;
    };
    const sha256 = async (value) => {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
      return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    };
    const response = await fetch("/api/fii-managers");
    const artifact = await response.json();
    const payload = {
      schema_version: artifact.provenance.schema_version,
      artifact_version: artifact.provenance.artifact_version,
      source: artifact.provenance.source,
      status: artifact.provenance.status,
      completeness: artifact.provenance.completeness,
      managers: artifact.managers,
    };
    const artifactValid =
      (await sha256(JSON.stringify(canonicalize(payload)))) === artifact.provenance.artifact_sha256;

    const managers = structuredClone(artifact.managers);
    managers.Kinea = [...managers.Kinea, "FAKE11"].sort();
    const changedPayload = { ...payload, managers };
    const evidence = {
      ...artifact.provenance,
      membership_count: Object.values(managers).reduce(
        (total, tickers) => total + tickers.length,
        0
      ),
      artifact_sha256: await sha256(JSON.stringify(canonicalize(changedPayload))),
      managers,
      selected_managers: ["Kinea"],
    };
    const screen = await fetch("/api/screen", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tickers: managers.Kinea,
        index_universe_provenance: [],
        fii_manager_universe_provenance: evidence,
      }),
    });
    return { artifactValid, status: screen.status, body: await screen.text() };
  });

  expect(result.artifactValid).toBe(true);
  expect(result.status).toBe(409);
  expect(result.body).toContain("Universe membership changed");
  expect(result.body).not.toContain("Traceback");
});
