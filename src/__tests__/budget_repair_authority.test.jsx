import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BudgetTab from "../features/budget/BudgetTab";
import { libraryFixture } from "./fixtures/budgetLibrary";
import {
  BudgetTestProvider,
  budgetNamespace,
  installBudgetTestBackend,
} from "./helpers/budgetCanonical";
import { useConfigSync } from "../hooks/useConfigSync";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("Canonical Budget repair authority", () => {
  it("preserves the dirty session when a storage event revokes its namespace", async () => {
    const backend = installBudgetTestBackend(libraryFixture());
    const dirty = vi.fn();
    let recovery;
    render(
      <BudgetTab
        onDirtyChange={dirty}
        onRecoveryChange={(value) => {
          recovery = value;
        }}
      />,
      {
        wrapper: BudgetTestProvider,
      }
    );
    fireEvent.click(await screen.findByRole("button", { name: "1", exact: true }));
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true));
    const cache = localStorage.getItem("meridian:budget-catalog-preview");
    const outbox = localStorage.getItem("meridian:pendingSync");
    act(() => {
      localStorage.setItem("meridian:dataNamespace", `dir:v1:${"c".repeat(64)}`);
      window.dispatchEvent(
        new window.StorageEvent("storage", {
          key: "meridian:dataNamespace",
          oldValue: budgetNamespace,
        })
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save", exact: true })).toBeNull()
    );
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(recovery?.download).toBeTypeOf("function");
    await screen.findByRole("button", { name: "Download unsaved Budget" });
    expect(localStorage.getItem("meridian:budget-catalog-preview")).toBe(cache);
    expect(localStorage.getItem("meridian:pendingSync")).toBe(outbox);
    expect(backend.requests.filter((request) => request.method === "POST")).toEqual([]);
  });
  it("blocks a lost authority without unmounting an authored draft, then recovers that same draft", async () => {
    const backend = installBudgetTestBackend(libraryFixture());
    const dirty = vi.fn();
    function Refresh() {
      const sync = useConfigSync();
      return <button onClick={sync.retryHydration}>Refresh saved authority</button>;
    }
    await act(async () => {
      render(
        <>
          <Refresh />
          <BudgetTab onDirtyChange={dirty} />
        </>,
        { wrapper: BudgetTestProvider }
      );
    });
    const precision = await screen.findByText("1", { selector: "button" });
    expect(precision).toHaveAccessibleName("1");
    expect(precision).toBeVisible();
    fireEvent.click(precision);
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true));
    const save = await screen.findByText("Save", { selector: "button" });
    expect(save).toHaveAccessibleName("Save");
    expect(save).toBeVisible();
    const refresh = screen.getByText("Refresh saved authority", { selector: "button" });
    expect(refresh).toHaveAccessibleName("Refresh saved authority");
    expect(refresh).toBeVisible();
    backend.setStatus("missing");
    await act(async () => {
      fireEvent.click(refresh);
    });
    await screen.findByText(/Saved Budget is unavailable/);
    expect(screen.queryByRole("button", { name: "Save", exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create Budget" })).toBeNull();
    expect(dirty).toHaveBeenLastCalledWith(true);
    backend.setStatus("ready");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
    });
    await waitFor(() => expect(save).toBeVisible());
    expect(save).toHaveAccessibleName("Save");
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(backend.requests.filter((request) => request.method === "POST")).toEqual([]);
  });
  it("keeps corrupt canonical data read-only without offering the retired Current reset", async () => {
    const backend = installBudgetTestBackend(null, { status: "corrupt", canCreate: false });
    render(<BudgetTab />, { wrapper: BudgetTestProvider });
    await screen.findByText(/Saved Budget is unavailable/);
    expect(screen.queryByRole("button", { name: /reset/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Create Budget/i })).toBeNull();
    expect(backend.requests.filter((request) => request.method === "POST")).toEqual([]);
  });

  it("keeps an edit that arrives before the mounted session runs its effects", async () => {
    installBudgetTestBackend(libraryFixture());
    const dirty = vi.fn();
    let clicked = false;
    let dirtyCallsAtClick;
    function ClickOnFirstCommit() {
      useConfigSync();
      useLayoutEffect(() => {
        const precision = screen.queryByRole("button", { name: "1", exact: true });
        if (clicked || !precision) return;
        clicked = true;
        dirtyCallsAtClick = dirty.mock.calls.length;
        precision.click();
      });
      return null;
    }
    render(
      <>
        <BudgetTab onDirtyChange={dirty} />
        <ClickOnFirstCommit />
      </>,
      { wrapper: BudgetTestProvider }
    );
    await waitFor(() => expect(clicked).toBe(true));
    expect(dirtyCallsAtClick).toBe(0);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "1", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true"
      )
    );
    expect(dirty).toHaveBeenLastCalledWith(true);
  });

  it("registers and clears canonical Budget draft dirtiness at the application boundary", async () => {
    installBudgetTestBackend(libraryFixture());
    const onDirtyChange = vi.fn();
    const view = render(<BudgetTab onDirtyChange={onDirtyChange} />, {
      wrapper: BudgetTestProvider,
    });
    fireEvent.click(await screen.findByRole("button", { name: "1", exact: true }));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    view.unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});
