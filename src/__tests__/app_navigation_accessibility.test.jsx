import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../hooks/usePersistedState", async () => {
  const { useState } = await import("react");
  const visibleTabs = {
    retirement: true,
    portfolio: true,
    stockselection: true,
    networth: true,
    budget: true,
    tax: true,
  };
  function useMockPersistedState(key, initialValue) {
    return useState(
      key === "meridian:activeTab"
        ? "networth"
        : key === "meridian:visibleTabs"
          ? visibleTabs
          : initialValue
    );
  }
  return {
    default: useMockPersistedState,
  };
});
vi.mock("../hooks/useConfigSync.jsx", () => ({
  useConfigSync: () => ({ syncReady: true, namespaceBlocked: false, syncStatus: "idle" }),
}));
vi.mock("../hooks/usePluginCredentialStatus", () => ({
  default: () => ({
    loading: false,
    configured: false,
    source: null,
    state: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("../hooks/useTheme.jsx", () => ({ useTheme: vi.fn() }));
vi.mock("../hooks/useI18n.jsx", () => ({ useI18n: vi.fn() }));
vi.mock("../components/ui/RemoteChangesBanner", () => ({ default: () => null }));
vi.mock("../components/ui/ThemePicker", () => ({ default: () => null }));
vi.mock("../components/ui/LangPicker", () => ({ default: () => null }));
vi.mock("../components/ui/CurrencyPicker", () => ({ default: () => null }));
vi.mock("../components/ui/InlineSelector", () => ({ default: () => null }));
vi.mock("../features/strategy/PortfolioTab", () => ({ default: () => null }));
vi.mock("../features/stockselection/StockSelectionTab", () => ({ default: () => null }));
vi.mock("../features/budget/BudgetTab", () => ({ default: () => null }));
vi.mock("../tax/TaxTab", () => ({ default: () => null }));
vi.mock("../features/retirement/RetirementTab", () => ({ default: () => null }));
vi.mock("../features/networth/NetWorthTab", () => ({ default: () => null }));

import App from "../App";
import { applyLang, T } from "../i18n";

afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("application navigation accessibility", () => {
  it("exposes and transfers the persisted current-page state", async () => {
    applyLang("en");
    render(<App />);
    await waitFor(() => {
      expect(screen.queryAllByText(T.common.loading)).toHaveLength(0);
    });

    const navigation = screen.getByRole("navigation", { name: T.common.mainNavigation });
    const netWorth = within(navigation).getByRole("button", { name: T.topTabs.netWorth });
    const retirement = within(navigation).getByRole("button", { name: T.topTabs.retirement });
    expect(
      within(navigation)
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "page")
    ).toHaveLength(1);
    expect(netWorth).toHaveAttribute("aria-current", "page");
    expect(retirement).not.toHaveAttribute("aria-current");

    fireEvent.click(retirement);
    expect(retirement).toHaveAttribute("aria-current", "page");
    expect(netWorth).not.toHaveAttribute("aria-current");
  });

  it("closes the Visible Tabs menu with Escape and returns focus to its trigger", async () => {
    applyLang("en");
    render(<App />);
    await waitFor(() => {
      expect(screen.queryAllByText(T.common.loading)).toHaveLength(0);
    });

    const navigation = screen.getByRole("navigation", { name: T.common.mainNavigation });
    const trigger = within(navigation).getByRole("button", { name: T.tabVisibility.title });
    trigger.focus();
    fireEvent.click(trigger);
    const choice = within(navigation)
      .getAllByRole("button", { name: new RegExp(T.topTabs.budget) })
      .find((button) => button.textContent === `✓${T.topTabs.budget}`);
    choice.focus();

    fireEvent.keyDown(choice, { key: "Escape" });

    expect(
      within(navigation).getAllByRole("button", { name: new RegExp(T.topTabs.budget) })
    ).toHaveLength(1);
    expect(document.activeElement).toBe(trigger);
  });

  it("closes the Visible Tabs menu when focus leaves it", async () => {
    applyLang("en");
    render(<App />);
    await waitFor(() => {
      expect(screen.queryAllByText(T.common.loading)).toHaveLength(0);
    });

    const navigation = screen.getByRole("navigation", { name: T.common.mainNavigation });
    const trigger = within(navigation).getByRole("button", { name: T.tabVisibility.title });
    const retirement = within(navigation).getByRole("button", { name: T.topTabs.retirement });
    fireEvent.click(trigger);
    const menuChoices = () =>
      within(navigation)
        .getAllByRole("button", { name: new RegExp(T.topTabs.budget) })
        .filter((button) => button.textContent === `✓${T.topTabs.budget}`);
    fireEvent.focusOut(trigger, { relatedTarget: menuChoices()[0] });
    expect(menuChoices()).toHaveLength(1);

    fireEvent.focusOut(menuChoices()[0], { relatedTarget: retirement });

    expect(menuChoices()).toHaveLength(0);
  });
});
