import { Buffer } from "node:buffer";
import { expect, test } from "@playwright/test";
import { waitForAppReady } from "./appReady.js";

const SHA = "c".repeat(64);
const REPLACED_SHA = "e".repeat(64);
const DEFAULTS = {
  csvFiles: [],
  pwcFiles: [],
  kist_rate: 0,
  married: false,
  spekCarryBack: false,
  spekCarryBackCap: "1000000",
  jointSplitScheduleByYear: {},
  noActivityYears: [],
  pauschbetragAlreadyUsedByYear: {},
  filingContextCompleteByYear: {},
};
const FIELDS = [
  {
    id: "kist_rate",
    label: "Extra rate",
    help: "Synthetic help for the extra rate.",
    kind: "enum",
    scope: "owner",
    stored_type: "number",
    options: [
      { value: 0, label: "None" },
      { value: 0.08, label: "Low" },
      { value: 0.09, label: "High" },
    ],
  },
  {
    id: "spekCarryBack",
    label: "Carry back",
    help: "Synthetic help for the carry back.",
    kind: "boolean",
    scope: "owner",
    stored_type: "boolean",
  },
];
const RECORD_EDITOR = {
  kind: "record_editor",
  id: "classifications",
  title: "Synthetic classifications",
  fields: [
    {
      id: "type",
      label: "Kind",
      help: "Synthetic help for the kind.",
      kind: "enum",
      scope: "analysis",
      stored_type: "string",
      options: [
        { value: "ALPHA", label: "Alpha" },
        { value: "BETA", label: "Beta" },
      ],
    },
  ],
  records: [
    { key: "ZZ0000000001", label: "Synthetic fund", values: { type: "ALPHA" }, overridden: false },
  ],
  put_operation: "putOverride",
  delete_operation: "deleteOverride",
};
const AMOUNTS = { "2023.engine": "2000.00", "2024.engine": "1234.50", "2024.pwc": "1111.11" };

function money(value) {
  return { kind: "money", value, currency: "EUR", scale: 2 };
}

function summary(year, variant) {
  return {
    id: `summary.${year}.${variant}`,
    label: `Synthetic summary ${year} ${variant}`,
    year,
    variant,
    sections: [
      {
        kind: "metrics",
        id: "totals",
        title: "Synthetic totals",
        items: [
          {
            id: "due",
            label: "Synthetic due",
            help: "Synthetic help for the due amount.",
            cell: money(AMOUNTS[`${year}.${variant}`]),
          },
        ],
      },
    ],
  };
}

function income(year) {
  return {
    id: `income.${year}.engine`,
    label: `Synthetic income ${year}`,
    year,
    sections: [
      {
        kind: "notices",
        id: "income",
        items: [{ level: "info", text: `Synthetic income notice ${year}`, reference: null }],
      },
    ],
  };
}

function presentation(id, state, ids) {
  return {
    analysis_id: id,
    views: [
      summary(2023, "engine"),
      income(2023),
      summary(2024, "engine"),
      income(2024),
      summary(2024, "pwc"),
    ],
    years: [2023, 2024],
    variants: [
      { id: "engine", label: "Synthetic engine" },
      { id: "pwc", label: "Synthetic report" },
    ],
    actions: [],
    format_locale: "de-DE",
    classification_version: state.version,
    source_fingerprints: { "a1.csv": state.sha },
    analysis_ids: ids,
  };
}

async function routeTax(context, { config, installed = true, overrides = {} }) {
  const state = { version: "v1", sha: SHA, calls: [], writes: [] };
  await context.route("**/api/config/user-configs", (route) => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    if (body) state.writes.push(body);
    return route.fulfill({
      json: {
        namespaceId: `dir:v1:${"d".repeat(64)}`,
        configs: body?.configs || { "meridian:tax": config },
        ...(body ? { saved: Object.keys(body.configs) } : {}),
      },
    });
  });
  await context.route("**/api/plugins", (route) =>
    route.fulfill({
      json: {
        registry: "readable",
        plugins: installed
          ? [
              {
                id: "meridian-tax-de",
                family: "tax",
                binding: { territory: "DE" },
                version: "1.0.0",
                contract_version: "1",
                contract_revision: "r1",
                state: "ready",
              },
            ]
          : [],
      },
    })
  );
  const answers = {
    analysisForm: () => ({
      fields: FIELDS,
      defaults: DEFAULTS,
      years: [2023, 2024],
      normalized_fields: ["csvFiles", "pwcFiles"],
    }),
    discoverAnalyses: (body) => ({
      revision: body.revision,
      write_back: false,
      normalized: {},
      auto: {},
      added: [],
    }),
    listSources: () => ({
      sources: [{ name: "a1.csv", kind: "statement", sha256: state.sha, size: 10, year: 2024 }],
      years: [2024],
    }),
    listOverrides: () => ({ classification_version: state.version, record_editor: RECORD_EDITOR }),
    computeChain: (body) =>
      body.cache_only
        ? { status: "not_cached" }
        : presentation(body.analysis.id, state, [body.analysis.id]),
    computeBatch: (body) =>
      body.cache_only
        ? { status: "not_cached" }
        : {
            presentations: body.analysis_ids.map((id) =>
              presentation(id, state, body.analysis_ids)
            ),
            classification_version: state.version,
            source_fingerprints: { "a1.csv": state.sha },
            analysis_ids: body.analysis_ids,
          },
    export: (body) => ({
      sections: [
        {
          kind: "notices",
          id: "readiness",
          items: [{ level: "info", text: `Synthetic export ${body.year}`, reference: null }],
        },
        {
          kind: "download",
          id: "file",
          label: "Synthetic export file",
          filename: `synthetic-export-${body.year}.txt`,
          content_type: "text/plain",
          content: `synthetic export ${body.year}`,
        },
      ],
    }),
    putOverride: () => {
      state.version = "v2";
      return { classification_version: state.version };
    },
    putSource: () => {
      state.sha = REPLACED_SHA;
      return { results: [{ name: "a1.csv", status: "stored", code: null, warnings: [] }] };
    },
    referenceTree: () => ({ nodes: [] }),
    ...overrides,
    referenceDoc: (body) => ({ path: body.path, title: "Synthetic", markdown: "# Synthetic" }),
  };
  await context.route("**/api/territories/DE/tax/*", async (route) => {
    const operation = route.request().url().split("?")[0].split("/").pop();
    const body = operation === "putSource" ? null : route.request().postDataJSON();
    state.calls.push({ operation, body });
    const answer = answers[operation];
    if (!answer) return route.fulfill({ status: 404, json: { detail: "unknown_operation" } });
    const json = await answer(body, state);
    if (json === ABORT) return route.abort();
    return route.fulfill({ json });
  });
  await context.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("tax"));
    globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
  });
  return state;
}

const ABORT = Symbol("abort");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function computeAndShow(page) {
  const compute = page.getByRole("button", { name: /COMPUTE/ });
  await expect(compute).toBeEnabled();
  await compute.click();
  await expect(page.getByText("1.234,50 €")).toBeVisible();
}

async function saveClassification(page) {
  await page.getByRole("tab", { name: "Classifications" }).click();
  await page.getByRole("combobox", { name: "Kind" }).selectOption({ label: "Beta" });
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("tab", { name: "Result" }).click();
}

function analysis(id, extra = {}) {
  return { ...DEFAULTS, id, name: `Synthetic ${id}`, csvFiles: ["a1.csv"], ...extra };
}

async function expectNoPageOverflow(page) {
  const geometry = await page.evaluate(() => ({
    viewportWidth: globalThis.innerWidth,
    documentScrollWidth: globalThis.document.documentElement.scrollWidth,
  }));
  expect(geometry.documentScrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(
    geometry.viewportWidth
  );
}

test("shows that the tax plug-in is not installed and shows no result", async ({
  context,
  page,
}) => {
  const state = await routeTax(context, {
    config: { activeId: "a1", analyses: [analysis("a1")] },
    installed: false,
  });
  await page.goto("/");
  await waitForAppReady(page);
  await expect(page.getByText("The tax plug-in is not installed")).toBeVisible();
  await expect(
    page.getByText("The owner installs the tax plug-in from a terminal.", { exact: false })
  ).toBeVisible();
  await expect(page.getByText("€")).toHaveCount(0);
  expect(state.calls).toEqual([]);
});

test("computes, navigates years and variants, exports and saves a classification", async ({
  context,
  page,
}) => {
  const state = await routeTax(context, {
    config: { activeId: "a1", analyses: [analysis("a1")] },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitForAppReady(page);

  await expect(page.getByText("Synthetic a1")).toBeVisible();
  await expect(page.getByText("No result. Compute the analysis to show a result.")).toBeVisible();
  await expect
    .poll(() => state.calls.filter((call) => call.operation === "computeChain").length)
    .toBe(1);
  expect(state.calls.find((call) => call.operation === "computeChain").body.cache_only).toBe(true);

  const compute = page.getByRole("button", { name: /COMPUTE/ });
  await expect(compute).toBeEnabled();
  await compute.click();
  await expect(page.getByText("1.234,50 €")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Synthetic summary 2024 engine" })).toBeVisible();

  await page.getByRole("button", { name: "Synthetic report" }).click();
  await expect(page.getByRole("tab", { name: "Synthetic summary 2024 pwc" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.getByText("1.111,11 €")).toBeVisible();
  await expect(page.getByText("1.234,50 €")).toHaveCount(0);

  const previous = page.getByRole("button", { name: "Previous tax year", exact: true });
  await previous.click();
  await expect(previous.locator("..").getByText("2023", { exact: true })).toBeVisible();
  await expect(page.getByText("2.000,00 €")).toBeVisible();
  await expect(page.getByText("1.111,11 €")).toHaveCount(0);

  await page.getByRole("tab", { name: "Export" }).click();
  await page.getByRole("button", { name: "Export 2023" }).click();
  await expect(page.getByText("Synthetic export 2023")).toBeVisible();
  await expect(page.getByText("synthetic-export-2023.txt")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toBe("synthetic-export-2023.txt");
  const exported = state.calls.find((call) => call.operation === "export").body;
  expect(exported).toMatchObject({ mode: "single", analysis_id: "a1", year: 2023, locale: "en" });

  await page.getByRole("tab", { name: "Classifications" }).click();
  await page.getByRole("combobox", { name: "Kind" }).selectOption({ label: "Beta" });
  await page.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(() => state.calls.filter((call) => call.operation === "putOverride").map((c) => c.body))
    .toEqual([{ isin: "ZZ0000000001", values: { type: "BETA" } }]);
  await page.getByRole("tab", { name: "Result" }).click();
  await expect(page.getByText("No result. Compute the analysis to show a result.")).toBeVisible();
  await expect(page.getByText("2.000,00 €")).toHaveCount(0);
});

test("sends an owner-scoped edit of one auto view to each sibling in the compute", async ({
  context,
  page,
}) => {
  const first = analysis("auto-o-2023", { auto: true, owner_key: "o", year: 2023 });
  const second = analysis("auto-o-2024", { auto: true, owner_key: "o", year: 2024 });
  const state = await routeTax(context, {
    config: { activeId: first.id, analyses: [first, second] },
  });
  await page.goto("/");
  await waitForAppReady(page);

  await page.getByRole("combobox", { name: "Extra rate" }).selectOption({ label: "High" });
  const compute = page.getByRole("button", { name: /COMPUTE/ });
  await expect(compute).toBeEnabled();
  await compute.click();
  await expect(page.getByText("2.000,00 €")).toBeVisible();

  const batch = state.calls.filter(
    (call) => call.operation === "computeBatch" && !call.body.cache_only
  );
  expect(batch).toHaveLength(1);
  expect(batch[0].body.analysis_ids).toEqual([first.id, second.id]);
  expect(batch[0].body.analyses.map((item) => [item.id, item.kist_rate, item.territory])).toEqual([
    [first.id, 0.09, "DE"],
    [second.id, 0.09, "DE"],
  ]);
});

test("shows a computed result without page overflow at 320px", async ({ context, page }) => {
  await routeTax(context, { config: { activeId: "a1", analyses: [analysis("a1")] } });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");
  await waitForAppReady(page);
  const compute = page.getByRole("button", { name: /COMPUTE/ });
  await expect(compute).toBeEnabled();
  await compute.click();
  await expect(page.getByText("1.234,50 €")).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByRole("tab", { name: "Classifications" }).click();
  await expect(page.getByText("Synthetic fund")).toBeVisible();
  await expectNoPageOverflow(page);
});

test("moves between the tax tabs with the arrow, Home and End keys", async ({ context, page }) => {
  await routeTax(context, { config: { activeId: "a1", analyses: [analysis("a1")] } });
  await page.goto("/");
  await waitForAppReady(page);
  await computeAndShow(page);

  const sections = page.getByRole("tablist", { name: "Tax sections" });
  const result = sections.getByRole("tab", { name: "Result" });
  await expect(result).toHaveAttribute("tabindex", "0");
  await expect(sections.getByRole("tab", { name: "Export" })).toHaveAttribute("tabindex", "-1");
  await result.focus();
  await page.keyboard.press("ArrowRight");
  const classifications = sections.getByRole("tab", { name: "Classifications" });
  await expect(classifications).toBeFocused();
  await expect(classifications).toHaveAttribute("aria-selected", "true");
  await expect(classifications).toHaveAttribute("tabindex", "0");
  await page.keyboard.press("End");
  await expect(sections.getByRole("tab", { name: "Reference" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(result).toBeFocused();
  await expect(result).toHaveAttribute("aria-selected", "true");

  const views = page.getByRole("tablist", { name: "Result views" });
  const summary = views.getByRole("tab", { name: "Synthetic summary 2024 engine" });
  await expect(summary).toHaveAttribute("tabindex", "0");
  await summary.focus();
  await page.keyboard.press("ArrowLeft");
  const incomeView = views.getByRole("tab", { name: "Synthetic income 2024" });
  await expect(incomeView).toBeFocused();
  await expect(incomeView).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Synthetic income notice 2024")).toBeVisible();
  await page.keyboard.press("Home");
  await expect(summary).toBeFocused();
  await expect(page.getByText("1.234,50 €")).toBeVisible();
});

test("never shows an old result after a classification save whose answer is lost", async ({
  context,
  page,
}) => {
  const state = await routeTax(context, {
    config: { activeId: "a1", analyses: [analysis("a1")] },
    overrides: {
      putOverride: (body, current) => {
        current.version = "v2";
        return ABORT;
      },
    },
  });
  await page.goto("/");
  await waitForAppReady(page);
  await computeAndShow(page);

  const readsBeforeSave = state.calls.filter((c) => c.operation === "listOverrides").length;
  await saveClassification(page);
  await expect(page.getByText("No result. Compute the analysis to show a result.")).toBeVisible();
  await expect(page.getByText("1.234,50 €")).toHaveCount(0);
  await expect
    .poll(() => state.calls.filter((c) => c.operation === "listOverrides").length)
    .toBeGreaterThan(readsBeforeSave);

  await computeAndShow(page);
  const computed = state.calls.filter((c) => c.operation === "computeChain" && !c.body.cache_only);
  expect(computed).toHaveLength(2);
});

test("drops a compute answer that arrives after a classification save", async ({
  context,
  page,
}) => {
  const held = deferred();
  let hold = false;
  const state = await routeTax(context, {
    config: { activeId: "a1", analyses: [analysis("a1")] },
    overrides: {
      computeChain: async (body, current) => {
        if (body.cache_only) return { status: "not_cached" };
        const answer = presentation(body.analysis.id, current, [body.analysis.id]);
        if (hold) await held.promise;
        return answer;
      },
    },
  });
  await page.goto("/");
  await waitForAppReady(page);
  hold = true;
  const compute = page.getByRole("button", { name: /COMPUTE/ });
  await expect(compute).toBeEnabled();
  await compute.click();
  await expect
    .poll(
      () => state.calls.filter((c) => c.operation === "computeChain" && !c.body.cache_only).length
    )
    .toBe(1);

  await saveClassification(page);
  await expect.poll(() => state.calls.filter((c) => c.operation === "putOverride").length).toBe(1);
  held.resolve();

  await expect(page.getByText("No result. Compute the analysis to show a result.")).toBeVisible();
  await expect(page.getByText("1.234,50 €")).toHaveCount(0);
});

test("clears the result when a statement file is replaced under the same name", async ({
  context,
  page,
}) => {
  const state = await routeTax(context, {
    config: { activeId: "a1", analyses: [analysis("a1")] },
  });
  await page.goto("/");
  await waitForAppReady(page);
  await computeAndShow(page);

  await page.getByLabel("Upload files", { exact: true }).setInputFiles({
    name: "a1.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("synthetic replacement\n"),
  });
  await expect(page.getByText("No result. Compute the analysis to show a result.")).toBeVisible();
  await expect(page.getByText("1.234,50 €")).toHaveCount(0);
  expect(state.sha).toBe(REPLACED_SHA);

  await computeAndShow(page);
  const last = state.calls.filter((c) => c.operation === "computeChain").at(-1);
  expect(last.body.cache_only).toBe(false);
});
