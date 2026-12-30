import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BudgetTab from "../features/budget/BudgetTab";
import { DEFAULT_BUDGET_CFG } from "../features/budget/useBudgetConfig";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { libraryFixture } from "./fixtures/budgetLibrary";
import { BudgetTestProvider, installBudgetTestBackend } from "./helpers/budgetCanonical";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const mount = async () => {
  await act(async () => {
    render(<BudgetTab />, { wrapper: BudgetTestProvider });
  });
};

describe("Sole canonical Budget initialization", () => {
  it("opens the existing catalog directly without a dataset selector or a Current write", async () => {
    const backend = installBudgetTestBackend(libraryFixture());
    await mount();
    await screen.findByRole("button", { name: "+ Group" });
    expect(screen.queryByRole("combobox", { name: "Structure", exact: true })).toBeNull();
    expect(screen.queryByText("Catalog preview", { exact: true })).toBeNull();
    expect(backend.requests.filter((request) => request.method === "POST")).toEqual([]);
    expect(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY))._budgetDataset).toEqual(
      backend.saved._budgetDataset
    );
  });

  it.each(["legacy", "empty"])(
    "explicitly initializes %s without writing the retired dataset",
    async (source) => {
      const backend = installBudgetTestBackend(source === "legacy" ? libraryFixture() : null, {
        status: "missing",
        source,
      });
      await mount();
      fireEvent.click(
        await screen.findByRole("button", {
          name: source === "legacy" ? "Upgrade saved Budget" : "Create Budget",
        })
      );
      await waitFor(() => expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).not.toBeNull());
      const posts = backend.requests.filter((request) => request.method === "POST");
      expect(posts).toHaveLength(1);
      expect(posts[0].url).toMatch(/\/budget-preview\/create$/);
      const body = JSON.parse(posts[0].body);
      if (source === "empty") expect(body.initialConfig).toEqual(DEFAULT_BUDGET_CFG);
      else expect(body).not.toHaveProperty("initialConfig");
    }
  );

  it.each(["missing", "corrupt"])(
    "does not recreate a %s previously initialized budget",
    async (status) => {
      const backend = installBudgetTestBackend(null, { status, canCreate: false });
      await mount();
      await screen.findByText(/Saved Budget is unavailable/);
      expect(
        screen.queryByRole("button", { name: /Create Budget|Upgrade saved Budget|reset Budget/i })
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
      await waitFor(() =>
        expect(backend.requests.filter((request) => !request.method)).toHaveLength(2)
      );
      expect(backend.requests.filter((request) => request.method === "POST")).toEqual([]);
    }
  );

  it("refuses an older backend even when it advertises a valid saved catalog", async () => {
    const backend = installBudgetTestBackend(libraryFixture(), { retired: false });
    await mount();
    await screen.findByText(/This backend is an older version/);
    expect(screen.queryByRole("button", { name: "+ Group" })).toBeNull();
    expect(backend.requests.filter((request) => request.method === "POST")).toEqual([]);
  });
});
