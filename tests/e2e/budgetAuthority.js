import { expect } from "@playwright/test";
import process from "node:process";
import { URL } from "node:url";
import { migrateBudgetSchema, validateBudgetConfig } from "../../src/features/budget/schema.js";

export const BUDGET_KEY = "meridian:budget-catalog-preview";
const RETIRED_KEY = "meridian:budget";
const syntheticIdentity = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-1111-4111-8111-111111111111",
  sourceFingerprint: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
};

export async function routeBudgetAuthority(surface, initial, namespaceId, onSave = () => {}) {
  const fixture = {
    decimals: 0,
    availableTags: [],
    fxRates: {},
    fxRatesByDate: {},
    imports: { appliedHashes: [] },
    importRules: [],
    tagHealthWarnings: [],
    yearTombstones: {},
    ...JSON.parse(JSON.stringify(initial)),
    _budgetDataset: initial._budgetDataset || syntheticIdentity,
  };
  for (const year of Object.values(fixture.years)) {
    for (const [month, records] of Object.entries(year.months || {})) {
      year.months[month] = {
        transactions: [],
        transactionTombstones: {},
        manualEntries: {},
        manualEntryMeta: {},
        manualEntryItemIds: {},
        imports: [],
        importBatchTombstones: {},
        ...records,
      };
    }
  }
  let saved = migrateBudgetSchema(fixture);
  expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
  const descriptor = { status: "ready", key: BUDGET_KEY, datasetId: saved._budgetDataset.id };
  const payload = (configs = { [BUDGET_KEY]: saved }) => ({
    namespaceId,
    retiredKeys: [RETIRED_KEY],
    budgetPreview: descriptor,
    configs,
    errors: {},
  });
  await surface.route("**/api/config/user-configs", async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: payload() });
    const { configs } = route.request().postDataJSON();
    expect(configs).not.toHaveProperty(RETIRED_KEY);
    expect(configs).not.toHaveProperty(BUDGET_KEY);
    return route.fulfill({ json: { ...payload(configs), saved: Object.keys(configs) } });
  });
  await surface.route("**/api/config/budget-preview", async (route) => {
    expect(route.request().method()).toBe("POST");
    const body = route.request().postDataJSON();
    expect(body.namespaceId).toBe(namespaceId);
    expect(body.datasetId).toBe(descriptor.datasetId);
    expect(body.config._budgetDataset).toEqual(saved._budgetDataset);
    saved = body.config;
    onSave(saved);
    return route.fulfill({ json: { ...payload(), saved: [BUDGET_KEY] } });
  });
  return {
    get saved() {
      return saved;
    },
  };
}

export async function saveBudgetFixture(page, namespaceId, config, deviceId) {
  const response = await page.request.post("/api/config/budget-preview", {
    headers: {
      origin: new URL(process.env.E2E_BASE_URL).origin,
      "sec-fetch-site": "same-origin",
    },
    data: {
      namespaceId,
      datasetId: config._budgetDataset.id,
      config,
      deviceId,
      version: 1,
    },
  });
  const payload = await response.json();
  expect(
    response.ok(),
    JSON.stringify({ status: response.status(), detail: payload.detail, errors: payload.errors })
  ).toBe(true);
  expect(payload).toMatchObject({ namespaceId, saved: [BUDGET_KEY], errors: {} });
  expect(payload.configs[BUDGET_KEY]._budgetDataset).toEqual(config._budgetDataset);
  return payload;
}
