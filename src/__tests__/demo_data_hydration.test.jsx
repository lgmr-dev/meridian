import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App.jsx";
import { ConfigSyncProvider } from "../hooks/useConfigSync.jsx";
import { I18nProvider } from "../hooks/useI18n.jsx";
import { ThemeProvider } from "../hooks/useTheme.jsx";

const TEST_NAMESPACE = `dir:v1:${"a".repeat(64)}`;
const BUDGET_KEY = "meridian:budget-catalog-preview";
const BUDGET_IDENTITY = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-1111-4111-8111-111111111111",
  sourceFingerprint: "a".repeat(64),
  createdAt: "2026-06-04T00:00:00.000Z",
};

function installLocalStorage() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function withMeta(value, version) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return {
      ...value,
      _meta: { deviceId: "demo-seed", writtenAt: "2026-06-04T00:00:00Z", version },
    };
  }
  return { value, _meta: { deviceId: "demo-seed", writtenAt: "2026-06-04T00:00:00Z", version } };
}

function installDemoDataFetch(dataSource = "yfinance") {
  const configs = {
    [BUDGET_KEY]: withMeta(
      {
        schemaVersion: 2,
        baseCurrency: "EUR",
        fxRates: {},
        fxRatesByDate: {},
        decimals: 0,
        availableTags: [],
        availableTagIds: {},
        tagHealthWarnings: [],
        imports: { appliedHashes: [] },
        importRules: [],
        yearTombstones: {},
        years: {},
        _budgetDataset: BUDGET_IDENTITY,
      },
      9
    ),
    "meridian:visibleTabs": withMeta(
      {
        retirement: true,
        portfolio: true,
        stockselection: true,
        networth: true,
        budget: true,
        tax: true,
      },
      10
    ),
    "meridian:dataSource": withMeta(dataSource, 11),
  };
  const posts = [];
  const fetchMock = vi.fn(async (url, options = {}) => {
    const path = String(url);
    if (path.includes("/api/config/user-configs")) {
      if (options.method === "POST") {
        posts.push(JSON.parse(options.body));
        return {
          ok: true,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            saved: Object.keys(posts.at(-1).configs),
            configs: posts.at(-1).configs,
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          namespaceId: TEST_NAMESPACE,
          configs,
          retiredKeys: ["meridian:budget"],
          budgetPreview: { status: "ready", key: BUDGET_KEY, datasetId: BUDGET_IDENTITY.id },
        }),
      };
    }
    if (path.includes("/api/config/data-dir")) {
      return {
        ok: true,
        json: async () => ({ path: "/workspace/.container-data", source: "env" }),
      };
    }
    if (path.includes("/api/plugins/meridian-provider-sharadar/credentials")) {
      return { ok: true, json: async () => ({ configured: false }) };
    }
    return { ok: true, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, posts };
}

function renderApp() {
  render(
    <ConfigSyncProvider>
      <ThemeProvider>
        <I18nProvider>
          <App />
        </I18nProvider>
      </ThemeProvider>
    </ConfigSyncProvider>
  );
}

describe("demo data hydration", () => {
  beforeEach(() => {
    installLocalStorage();
    vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "dev-local") });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps contributor-seeded tabs visible and yfinance selected", async () => {
    const { fetchMock } = installDemoDataFetch();

    renderApp();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "RETIREMENT" })).toBeInTheDocument()
    );
    for (const name of ["STRATEGY", "STOCK SELECTION", "NET WORTH", "BUDGET", "TAX"]) {
      expect(screen.getAllByRole("button", { name }).length).toBeGreaterThan(0);
    }
    expect(screen.getByText("yfinance")).toBeInTheDocument();
    expect(screen.queryByText("Set data directory")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/config/user-configs");
    expect(localStorage.getItem("meridian:budget")).toBeNull();
    expect(JSON.parse(localStorage.getItem(BUDGET_KEY))._budgetDataset).toEqual(BUDGET_IDENTITY);
  }, 30000);

  it("uses yfinance without overwriting a saved Sharadar preference when the key is unavailable", async () => {
    const { posts } = installDemoDataFetch("sharadar");

    renderApp();

    await waitFor(() => expect(screen.getByText("yfinance")).toBeInTheDocument());
    expect(posts).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem("meridian:dataSource"))).toEqual(
      withMeta("sharadar", 11)
    );
    const pending = JSON.parse(localStorage.getItem("meridian:pendingSync") || "{}");
    expect(pending.configs || {}).not.toHaveProperty("meridian:dataSource");
  }, 30000);
});
