import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import "../features/budget/BudgetTab";
import { libraryFixture } from "./fixtures/budgetLibrary";
import {
  BudgetTestProvider,
  budgetNamespace,
  installBudgetTestBackend,
} from "./helpers/budgetCanonical";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the real App's revoked Budget draft downloadable without any storage or API write", async () => {
  localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
  const backend = installBudgetTestBackend(libraryFixture());
  const createObjectURL = vi
    .fn()
    .mockImplementationOnce(() => {
      throw new Error("Unavailable download");
    })
    .mockReturnValue("blob:synthetic-budget-recovery");
  const OriginalURL = URL;
  vi.stubGlobal(
    "URL",
    class extends OriginalURL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = vi.fn();
    }
  );
  vi.spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await act(async () => {
    render(<App />, { wrapper: BudgetTestProvider });
  });
  const precision = await screen.findByText("1", { selector: "button" });
  expect(precision).toHaveAccessibleName("1");
  expect(precision).toBeVisible();
  fireEvent.click(precision);
  const save = await screen.findByText("Save", { selector: "button" });
  expect(save).toHaveAccessibleName("Save");
  expect(save).toBeVisible();
  const cache = localStorage.getItem("meridian:budget-catalog-preview");
  const outbox = localStorage.getItem("meridian:pendingSync");
  const postsBefore = backend.requests.filter((request) => request.method === "POST");
  act(() => {
    localStorage.setItem("meridian:dataNamespace", `dir:v1:${"c".repeat(64)}`);
    window.dispatchEvent(
      new window.StorageEvent("storage", {
        key: "meridian:dataNamespace",
        oldValue: budgetNamespace,
      })
    );
  });
  const notice = await screen.findByRole("alert");
  const download = within(notice).getByRole("button", { name: "Download unsaved Budget" });
  expect(download).toBeVisible();
  expect(save).toBeInTheDocument();
  expect(save).not.toBeVisible();
  expect(save.closest("[inert]")).not.toBeNull();
  expect(within(notice).queryByRole("button", { name: "Save", exact: true })).toBeNull();
  expect(within(notice).queryByRole("button", { name: "RETRY LOADING" })).toBeNull();
  fireEvent.click(download);
  await screen.findByText(/The download failed/);
  fireEvent.click(download);
  await waitFor(() => expect(screen.queryByText(/The download failed/)).toBeNull());
  const blob = createObjectURL.mock.calls[1][0];
  const text = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
  const recovered = JSON.parse(text);
  expect(recovered.decimals).toBe(1);
  expect(recovered._budgetDataset).toEqual(backend.saved._budgetDataset);
  expect(backend.saved.decimals).toBe(0);
  expect(localStorage.getItem("meridian:budget-catalog-preview")).toBe(cache);
  expect(localStorage.getItem("meridian:pendingSync")).toBe(outbox);
  expect(backend.requests.filter((request) => request.method === "POST")).toEqual(postsBefore);
});
