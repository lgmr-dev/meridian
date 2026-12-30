import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync";
import {
  DEFAULT_BUDGET_CFG,
  applyBudgetMountMigration,
  useBudgetConfig,
} from "../features/budget/useBudgetConfig";
import { migrateBudgetSchema, validateBudgetConfig } from "../features/budget/schema";

const KEY = "meridian:budget-catalog-preview";
const dataset = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-1111-4111-8111-111111111111",
  sourceFingerprint: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
};
const namespaceId = `dir:v1:${"a".repeat(64)}`;
const clone = (x) => JSON.parse(JSON.stringify(x));
const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
const outbox = () => JSON.parse(localStorage.getItem("meridian:pendingSync") || "null");
const ids = (cfg) => cfg.years[2026].months[1].transactions.map((tx) => tx.id).sort();
let saved;
let requests;
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("navigator", {
    locks: { request: async (_name, _options, operation) => operation() },
  });
  requests = [];
  saved = migrateBudgetSchema({
    ...clone(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    baseCurrency: "EUR",
    years: {
      2026: {
        type: "dynamic",
        groups: [
          {
            id: "g",
            name: "Income",
            type: "income",
            categories: [
              {
                id: "c",
                name: "Work",
                items: [
                  { id: "i", name: "Salary" },
                  { id: "j", name: "Bonus" },
                ],
              },
            ],
          },
        ],
        months: { 1: { transactions: [], imports: [], manualEntries: {} } },
      },
    },
  });
  saved = { ...applyBudgetMountMigration(saved), _budgetDataset: dataset };
  expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
  localStorage.setItem(KEY, JSON.stringify(saved));
  localStorage.setItem("meridian:dataNamespace", namespaceId);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options = {}) => {
      if (options.method !== "POST")
        return {
          ok: true,
          json: async () => ({
            namespaceId,
            retiredKeys: ["meridian:budget"],
            configs: { [KEY]: saved },
            budgetPreview: { key: KEY, status: "ready", datasetId: dataset.id },
          }),
        };
      const sent = JSON.parse(options.body);
      return new Promise((resolve) =>
        requests.push({
          url,
          sent,
          acknowledge: () => {
            saved = sent.config || saved;
            resolve({
              ok: true,
              json: async () => ({
                namespaceId,
                saved: [KEY],
                configs: { [KEY]: sent.config },
                budgetPreview: { key: KEY, status: "ready", datasetId: dataset.id },
                errors: {},
              }),
            });
          },
        })
      );
    })
  );
});
afterEach(() => {
  for (const request of requests) {
    expect(request.url).toMatch(/\/api\/config\/budget-preview$/);
    expect(request.sent.datasetId).toBe(dataset.id);
    expect(request.sent.namespaceId).toBe(namespaceId);
    expect(request.sent.config._budgetDataset).toEqual(dataset);
  }
  cleanup();
  vi.unstubAllGlobals();
});
const mount = () =>
  renderHook(() => ({ sync: useConfigSync(), budget: useBudgetConfig(KEY, dataset.id) }), {
    wrapper,
  });
const transaction = (id) => ({
  id,
  date: "2026-01-06",
  amount: 100,
  currency: "EUR",
  tag: "Salary",
});

it("keeps an unreadable shared cache retryable without overwriting its queue", async () => {
  const mounted = mount();
  await waitFor(() => expect(mounted.result.current.sync.syncReady).toBe(true));
  act(() => mounted.result.current.budget.addTransactions(2026, 1, [transaction("a")]));
  const getItem = window.Storage.prototype.getItem;
  const read = vi.spyOn(window.Storage.prototype, "getItem").mockImplementation(function (key) {
    if (key === KEY) throw new window.DOMException("Storage unavailable", "SecurityError");
    return getItem.call(this, key);
  });
  try {
    await act(async () => mounted.result.current.budget.saveDraft());
    expect(mounted.result.current.budget.persistenceIssue).toBe("storage");
    expect(mounted.result.current.budget.isDirty).toBe(true);
    expect(outbox()?.configs?.[KEY]).toBeUndefined();
  } finally {
    read.mockRestore();
  }
  await act(async () => mounted.result.current.budget.saveDraft());
  expect(ids(outbox().configs[KEY])).toEqual(["a"]);
});

it("blocks an unseen sibling currency conflict without relabeling its implicit amount", async () => {
  const a = mount();
  const b = mount();
  await waitFor(() =>
    expect(a.result.current.sync.syncReady && b.result.current.sync.syncReady).toBe(true)
  );
  act(() => a.result.current.budget.upd("baseCurrency", "USD"));
  act(() => b.result.current.budget.updateManualEntry(2026, 1, "Salary", 100));
  await act(async () => b.result.current.budget.saveDraft());
  await act(async () => a.result.current.budget.saveDraft());
  expect(a.result.current.budget.persistenceIssue).toBe("conflict");
  expect(a.result.current.budget.isDirty).toBe(true);
  expect(outbox().configs[KEY].baseCurrency).toBe("EUR");
  expect(outbox().configs[KEY].years[2026].months[1].manualEntries.Salary).toBe(100);
});

it("retains disjoint same-key saves before storage events arrive", async () => {
  const a = mount();
  const b = mount();
  await waitFor(() =>
    expect(a.result.current.sync.syncReady && b.result.current.sync.syncReady).toBe(true)
  );
  act(() => a.result.current.budget.addTransactions(2026, 1, [transaction("a")]));
  act(() => b.result.current.budget.addTransactions(2026, 1, [transaction("b")]));
  await act(async () => a.result.current.budget.saveDraft());
  await act(async () => b.result.current.budget.saveDraft());
  expect(ids(outbox().configs[KEY])).toEqual(["a", "b"]);
  expect(ids(JSON.parse(localStorage.getItem(KEY)))).toEqual(["a", "b"]);
  await act(async () =>
    window.dispatchEvent(
      new window.StorageEvent("storage", {
        key: KEY,
        newValue: localStorage.getItem(KEY),
      })
    )
  );
  await act(async () => window.dispatchEvent(new window.Event("beforeunload")));
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  await act(async () => requests.forEach((request) => request.acknowledge()));
  a.unmount();
  b.unmount();
  const reloaded = mount();
  await waitFor(() => expect(reloaded.result.current.sync.syncReady).toBe(true));
  expect(ids(reloaded.result.current.budget.cfg)).toEqual(["a", "b"]);
});

it("keeps disjoint manual values in both the queued and local saved Budget", async () => {
  const a = mount();
  const b = mount();
  await waitFor(() =>
    expect(a.result.current.sync.syncReady && b.result.current.sync.syncReady).toBe(true)
  );
  act(() => a.result.current.budget.updateManualEntry(2026, 1, "Salary", 100));
  act(() => b.result.current.budget.updateManualEntry(2026, 1, "Bonus", 50));
  await act(async () => a.result.current.budget.saveDraft());
  await act(async () => b.result.current.budget.saveDraft());
  for (const value of [outbox().configs[KEY], JSON.parse(localStorage.getItem(KEY))]) {
    expect(value.years[2026].months[1].manualEntries).toEqual({ Salary: 100, Bonus: 50 });
  }
});

it.each(["addition", "amount edit", "deletion"])(
  "preserves an unsaved %s through the prior acknowledgement and saves it only on the next Save",
  async (kind) => {
    const mounted = mount();
    await waitFor(() => expect(mounted.result.current.sync.syncReady).toBe(true));
    act(() => mounted.result.current.budget.addTransactions(2026, 1, [transaction("a")]));
    await act(async () => expect(mounted.result.current.budget.saveDraft()).toBe(true));
    expect(outbox()?.configs[KEY]).toBeDefined();
    expect(mounted.result.current.sync.syncError).toBe(null);
    await act(async () => window.dispatchEvent(new window.Event("beforeunload")));
    await waitFor(() => expect(requests.length).toBe(1), { timeout: 2000 });
    act(() => {
      if (kind === "addition")
        mounted.result.current.budget.addTransactions(2026, 1, [transaction("b")]);
      if (kind === "amount edit")
        mounted.result.current.budget.updateTransaction(2026, 1, "a", { amount: 250 });
      if (kind === "deletion") mounted.result.current.budget.removeTransaction(2026, 1, "a");
    });
    const unsaved = clone(mounted.result.current.budget.cfg.years[2026].months[1]);
    expect(mounted.result.current.budget.isDirty).toBe(true);
    await act(async () => requests[0].acknowledge());
    expect(mounted.result.current.budget.cfg.years[2026].months[1]).toEqual(unsaved);
    expect(mounted.result.current.budget.isDirty).toBe(true);
    expect(saved.years[2026].months[1].transactions).toHaveLength(1);
    expect(saved.years[2026].months[1].transactions[0].amount).toBe(100);
    await act(async () => expect(mounted.result.current.budget.saveDraft()).toBe(true));
    await act(async () => window.dispatchEvent(new window.Event("beforeunload")));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].sent.config.years[2026].months[1].transactions).toEqual(
      unsaved.transactions
    );
    await act(async () => requests[1].acknowledge());
    expect(mounted.result.current.budget.isDirty).toBe(false);
    mounted.unmount();
  }
);
