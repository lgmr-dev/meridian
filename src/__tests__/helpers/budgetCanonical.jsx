import { vi } from "vitest";
import { ConfigSyncProvider } from "../../hooks/useConfigSync";
import { I18nProvider } from "../../hooks/useI18n";
import {
  applyBudgetMountMigration,
  DEFAULT_BUDGET_CFG,
} from "../../features/budget/useBudgetConfig";
import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY } from "../../features/budget/datasetIdentity";

export const budgetNamespace = `dir:v1:${"b".repeat(64)}`;
export const budgetIdentity = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-1111-4111-8111-111111111111",
  sourceFingerprint: "b".repeat(64),
  createdAt: "2000-01-01T00:00:00.000Z",
};

export function installBudgetTestBackend(
  config,
  { source = "empty", status = "ready", canCreate = true, retired = true } = {}
) {
  let saved = config
    ? {
        ...applyBudgetMountMigration(globalThis.structuredClone(config)),
        _budgetDataset: budgetIdentity,
      }
    : null;
  let descriptorStatus = status;
  const requests = [];
  const payload = () => ({
    namespaceId: budgetNamespace,
    retiredKeys: retired ? [CURRENT_BUDGET_KEY] : [],
    configs: saved && descriptorStatus === "ready" ? { [PREVIEW_BUDGET_KEY]: saved } : {},
    issues: {},
    errors: {},
    budgetPreview: {
      status: descriptorStatus,
      key: PREVIEW_BUDGET_KEY,
      ...(descriptorStatus === "ready" ? { datasetId: budgetIdentity.id } : { canCreate, source }),
    },
  });
  localStorage.setItem("meridian:dataNamespace", budgetNamespace);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options = {}) => {
      requests.push({ url: String(url), ...options });
      if (!options.method || options.method === "GET")
        return { ok: true, json: async () => payload() };
      const body = JSON.parse(options.body);
      if (String(url).endsWith("/budget-preview/create")) {
        saved = {
          ...globalThis.structuredClone(body.initialConfig || config || DEFAULT_BUDGET_CFG),
          _budgetDataset: budgetIdentity,
        };
        descriptorStatus = "ready";
      } else if (String(url).endsWith("/budget-preview")) {
        saved = body.config;
      } else throw new Error("Unexpected test HTTP mutation");
      return { ok: true, json: async () => ({ ...payload(), saved: [PREVIEW_BUDGET_KEY] }) };
    })
  );
  return {
    requests,
    get saved() {
      return saved;
    },
    setStatus(next) {
      descriptorStatus = next;
    },
  };
}

export function BudgetTestProvider({ children }) {
  return (
    <I18nProvider>
      <ConfigSyncProvider>{children}</ConfigSyncProvider>
    </I18nProvider>
  );
}
