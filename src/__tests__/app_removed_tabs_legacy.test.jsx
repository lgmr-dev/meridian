import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App.jsx";
import { ConfigSyncProvider } from "../hooks/useConfigSync.jsx";
import { I18nProvider } from "../hooks/useI18n.jsx";
import { ThemeProvider } from "../hooks/useTheme.jsx";
import { T } from "../i18n";

vi.mock("../features/strategy/PortfolioTab", () => ({ default: () => null }));
vi.mock("../features/stockselection/StockSelectionTab", () => ({ default: () => null }));
vi.mock("../features/budget/BudgetTab", () => ({ default: () => null }));
vi.mock("../tax/TaxTab", () => ({ default: () => null }));
vi.mock("../features/retirement/RetirementTab", () => ({ default: () => null }));
vi.mock("../features/networth/NetWorthTab", () => ({ default: () => null }));

const TEST_NAMESPACE = `dir:v1:${"b".repeat(64)}`;
const LEGACY_VISIBLE_TABS = {
  retirement: true,
  portfolio: true,
  stockselection: true,
  networth: true,
  realestatebr: true,
  budget: true,
  insights: true,
  tax: true,
};

function installLocalStorage(entries) {
  const store = new Map(Object.entries(entries));
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

const ONLY_REMOVED_TABS_VISIBLE = {
  retirement: false,
  portfolio: false,
  stockselection: false,
  networth: false,
  realestatebr: true,
  budget: false,
  insights: true,
  tax: false,
};

function installBackend(visibleTabs = LEGACY_VISIBLE_TABS) {
  const configs = {
    "meridian:visibleTabs": {
      ...visibleTabs,
      _meta: { deviceId: "legacy-device", writtenAt: "2026-06-04T00:00:00Z", version: 3 },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options = {}) => {
      const path = String(url);
      if (path.includes("/api/config/user-configs")) {
        const body = options.method === "POST" ? JSON.parse(options.body) : null;
        return {
          ok: true,
          json: async () =>
            body
              ? {
                  namespaceId: TEST_NAMESPACE,
                  saved: Object.keys(body.configs),
                  configs: body.configs,
                }
              : { namespaceId: TEST_NAMESPACE, configs },
        };
      }
      if (path.includes("/api/config/data-dir")) {
        return { ok: true, json: async () => ({ path: "/synthetic", source: "env" }) };
      }
      if (path.includes("/api/plugins/meridian-provider-sharadar/credentials")) {
        return { ok: true, json: async () => ({ configured: false }) };
      }
      return { ok: true, json: async () => ({}) };
    })
  );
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

describe("legacy tab preferences that name removed tabs", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "legacy-device") });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens the first supported tab when the saved active tab is realestatebr", async () => {
    installLocalStorage({
      "meridian:activeTab": JSON.stringify("realestatebr"),
      "meridian:visibleTabs": JSON.stringify(LEGACY_VISIBLE_TABS),
    });
    installBackend();

    renderApp();

    const navigation = await screen.findByRole("navigation", { name: T.common.mainNavigation });
    await waitFor(() =>
      expect(
        within(navigation).getByRole("button", { name: T.topTabs.retirement })
      ).toHaveAttribute("aria-current", "page")
    );
    expect(
      within(navigation)
        .getAllByRole("button")
        .map((button) => button.textContent)
        .filter(Boolean)
    ).toEqual([
      T.topTabs.retirement,
      T.topTabs.portfolio,
      T.topTabs.stockSelection,
      T.topTabs.netWorth,
      T.topTabs.budget,
      T.topTabs.tax,
    ]);
    expect(JSON.parse(localStorage.getItem("meridian:activeTab"))).toBe("retirement");
    expect(JSON.parse(localStorage.getItem("meridian:visibleTabs"))).toMatchObject({
      realestatebr: true,
      insights: true,
    });
  });

  it("opens Stock Selection for the older valuation tab key", async () => {
    const visibleTabs = { ...LEGACY_VISIBLE_TABS, valuation: true };
    installLocalStorage({
      "meridian:activeTab": JSON.stringify("valuation"),
      "meridian:visibleTabs": JSON.stringify(visibleTabs),
    });
    installBackend(visibleTabs);

    renderApp();

    const navigation = await screen.findByRole("navigation", { name: T.common.mainNavigation });
    await waitFor(() =>
      expect(
        within(navigation).getByRole("button", { name: T.topTabs.stockSelection })
      ).toHaveAttribute("aria-current", "page")
    );
    expect(JSON.parse(localStorage.getItem("meridian:activeTab"))).toBe("stockselection");
  });

  it("shows the first supported tab when only removed tabs were visible", async () => {
    installLocalStorage({
      "meridian:activeTab": JSON.stringify("insights"),
      "meridian:visibleTabs": JSON.stringify(ONLY_REMOVED_TABS_VISIBLE),
    });
    installBackend(ONLY_REMOVED_TABS_VISIBLE);

    renderApp();

    const navigation = await screen.findByRole("navigation", { name: T.common.mainNavigation });
    await waitFor(() =>
      expect(
        within(navigation).getByRole("button", { name: T.topTabs.retirement })
      ).toHaveAttribute("aria-current", "page")
    );
    expect(
      within(navigation)
        .getAllByRole("button")
        .map((button) => button.textContent)
        .filter(Boolean)
    ).toEqual([T.topTabs.retirement]);
    fireEvent.click(within(navigation).getByRole("button", { name: T.tabVisibility.title }));
    const retirementChoice = screen
      .getAllByRole("button", { name: new RegExp(T.topTabs.retirement) })
      .find((button) => button.closest("nav") === navigation && button.disabled);
    expect(retirementChoice?.textContent).toBe(`\u2713${T.topTabs.retirement}`);
    expect(JSON.parse(localStorage.getItem("meridian:visibleTabs"))).toMatchObject(
      ONLY_REMOVED_TABS_VISIBLE
    );
  });
});
