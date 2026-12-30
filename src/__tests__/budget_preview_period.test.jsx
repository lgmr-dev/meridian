import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import BudgetTab from "../features/budget/BudgetTab";
import { ConfigSyncProvider } from "../hooks/useConfigSync";
import { applyBudgetMountMigration, DEFAULT_BUDGET_CFG } from "../features/budget/useBudgetConfig";
import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("retains a device-local year choice and announces its canonical fallback without a financial write", async () => {
  vi.stubGlobal("navigator", {
    locks: { request: async (_name, _options, operation) => operation() },
  });
  const namespaceId = `dir:v1:${"b".repeat(64)}`;
  const id = "11111111-1111-4111-8111-111111111111";
  const fixture = (year) =>
    applyBudgetMountMigration({
      ...globalThis.structuredClone(DEFAULT_BUDGET_CFG),
      schemaVersion: undefined,
      _mergeMeta: { topLevel: {}, years: {} },
      years: { [year]: { type: "dynamic", groups: [], months: {} } },
    });
  const current = fixture(2025);
  const preview = {
    ...fixture(2024),
    _budgetDataset: {
      schemaVersion: 1,
      kind: "catalog-preview",
      id,
      sourceFingerprint: "a".repeat(64),
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const posts = [];
  localStorage.setItem("meridian:dataNamespace", namespaceId);
  localStorage.setItem("meridian:budget:layout:selectedYear", "2025");
  localStorage.setItem(CURRENT_BUDGET_KEY, JSON.stringify(current));
  localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(preview));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options = {}) => {
      if (options.method === "POST") posts.push(options.body);
      return {
        ok: true,
        json: async () => ({
          namespaceId,
          retiredKeys: [CURRENT_BUDGET_KEY],
          configs: { [PREVIEW_BUDGET_KEY]: preview },
          budgetPreview: {
            status: "ready",
            key: PREVIEW_BUDGET_KEY,
            datasetId: id,
          },
        }),
      };
    })
  );
  await act(async () =>
    render(
      <ConfigSyncProvider>
        <BudgetTab />
      </ConfigSyncProvider>
    )
  );
  await waitFor(() =>
    expect(screen.getByText("2025 is not available in this budget. Showing 2024.")).toBeVisible()
  );
  await waitFor(() =>
    expect(localStorage.getItem("meridian:budget:layout:selectedYear")).toBe("2024")
  );
  expect(posts).toEqual([]);
  expect(screen.queryByRole("combobox", { name: "Structure", exact: true })).toBeNull();
  expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBeNull();
  expect(screen.queryByRole("button", { name: "Download older Budget recovery" })).toBeNull();
  expect(screen.queryByText(/Older Budget browser data/)).toBeNull();
  const archive = JSON.parse(localStorage.getItem(`meridian:retiredBudgetRecovery:${namespaceId}`));
  expect(archive.entries[0].cacheRaw).toBe(JSON.stringify(current));
  expect(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY))).toEqual(preview);
});
