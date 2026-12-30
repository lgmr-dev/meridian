import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CurrencyInput, DisplayCurrencies } from "../components/ui/CurrencyInput";
import { applyLang } from "../i18n";
import { FxRatesCard, SnapshotNav } from "../features/networth/NetWorthContent";
import NetWorthSidebar from "../features/networth/NetWorthSidebar";
import {
  migrateNetWorthConfig,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";
import { validateCurrency } from "../utils/fetchFxRate";

const snapshot = (id = "snapshot-1", date = "2026-01-31") => {
  const [year, month, day] = date.split("-");
  return {
    id,
    date,
    label: `${day}/${month}/${year}`,
    accounts: [],
    cashflows: [],
    fxRates: {},
  };
};

const config = (patch = {}) => ({
  schemaVersion: 1,
  baseCurrency: "EUR",
  displayCurrencies: ["EUR"],
  availableTags: [],
  availableAssetClasses: [],
  groupTagWeights: {},
  snapshots: [],
  ...patch,
});

function sidebarConfig(availableAssetClasses) {
  return {
    cfg: config({ availableAssetClasses }),
    isDirty: false,
    exportJSON: vi.fn(),
    importJSON: vi.fn(),
    upd: vi.fn(),
    removeAvailableTag: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    renameAvailableAssetClass: vi.fn(),
    removeAvailableAssetClass: vi.fn(),
    mergeAvailableAssetClasses: vi.fn(() => ({ ok: true })),
  };
}

beforeEach(() => {
  applyLang("en");
  Object.defineProperty(globalThis.HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  applyLang("en");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete globalThis.HTMLElement.prototype.scrollIntoView;
});

describe("Round 30 persisted boundaries", () => {
  it("accepts an absent legacy schema marker but rejects a present null marker", () => {
    const legacy = config();
    delete legacy.schemaVersion;
    expect(validateNetWorthPersistedConfig(legacy)).toBe(true);
    expect(migrateNetWorthConfig(legacy).schemaVersion).toBe(1);

    const malformed = { ...legacy, schemaVersion: null };
    expect(validateNetWorthPersistedConfig(malformed)).toBe(false);
    expect(() => migrateNetWorthConfig(malformed)).toThrow(/schema version/i);
  });

  it("keeps a direct legacy balance authoritative over an all-zero blank holding placeholder", () => {
    const legacy = config({
      snapshots: [
        {
          ...snapshot(),
          accounts: [
            {
              id: "account-1",
              name: "Savings",
              person: "Alex",
              category: "Cash",
              EUR: 100,
              assetClasses: [
                {
                  id: "class-1",
                  name: "Equity",
                  holdings: [
                    {
                      id: "holding-1",
                      ticker: "",
                      qty: 0,
                      costBasis: 0,
                      currentValue: 0,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    const migrated = migrateNetWorthConfig(legacy);
    expect(migrated.snapshots[0].accounts[0].manualBalances).toEqual({ EUR: 100 });
  });
});

describe("Round 30 currency validation truthfulness", () => {
  it("preserves valid, unsupported, provider-unavailable, and transport states", async () => {
    const response = (body, ok = true) => ({ ok, json: vi.fn().mockResolvedValue(body) });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ valid: true, code: "EUR" }))
      .mockResolvedValueOnce(
        response({ valid: false, code: "ZZZ", error_code: "unsupported_currency" })
      )
      .mockResolvedValueOnce(
        response({ valid: false, code: "EUR", error_code: "provider_unavailable" })
      )
      .mockResolvedValueOnce(response({}, false))
      .mockRejectedValueOnce(new TypeError("synthetic transport failure"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(validateCurrency("EUR")).resolves.toBe("valid");
    await expect(validateCurrency("ZZZ")).resolves.toBe("invalid");
    await expect(validateCurrency("EUR")).resolves.toBe("unavailable");
    await expect(validateCurrency("EUR")).resolves.toBe("unavailable");
    await expect(validateCurrency("EUR")).resolves.toBe("unavailable");
  });

  it("does not call a retryable provider outage an unknown base currency", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          valid: false,
          code: "USD",
          error_code: "provider_unavailable",
        }),
      })
    );
    const onChange = vi.fn();
    render(<CurrencyInput value="EUR" onChange={onChange} ariaLabel="Base currency" />);

    fireEvent.change(screen.getByRole("textbox", { name: "Base currency" }), {
      target: { value: "USD" },
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
      await Promise.resolve();
    });

    const input = screen.getByRole("textbox", { name: "Base currency" });
    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(input).toHaveAccessibleDescription(/temporarily unavailable/i);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps display-currency transport failures retryable without adding the code", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    const onChange = vi.fn();
    render(
      <DisplayCurrencies
        currencies={["EUR"]}
        onChange={onChange}
        inputAriaLabel="Display currencies"
        addAriaLabel="Add display currency"
      />
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Display currencies" }), {
      target: { value: "USD" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add display currency" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const input = screen.getByRole("textbox", { name: "Display currencies" });
    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(input).toHaveAccessibleDescription(/temporarily unavailable/i);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Round 30 honest picker semantics", () => {
  it("exposes snapshot choices as current-aware ordinary buttons, not an unmanaged listbox", () => {
    const snapshots = [snapshot("snapshot-1"), snapshot("snapshot-2", "2026-02-28")];
    render(
      <SnapshotNav
        snapshots={snapshots}
        viewingIdx={0}
        setViewingIdx={vi.fn()}
        config={{
          cfg: { snapshots },
          duplicateSnapshot: vi.fn(),
          updateSnapshot: vi.fn(),
          deleteSnapshot: vi.fn(),
        }}
        dirtyMap={{}}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Choose snapshot" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Choose snapshot" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /31\/01\/2026/ })).toHaveAttribute(
      "aria-current",
      "date"
    );
  });
});

describe("Round 30 inline confirmation focus", () => {
  it("focuses and Escape-cancels asset-class remove and merge confirmations", async () => {
    const view = render(
      <NetWorthSidebar
        config={sidebarConfig(["Crypto", "Cryptocurrencies"])}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );

    const removeOpener = screen.getAllByRole("button", { name: "Remove" })[0];
    removeOpener.focus();
    fireEvent.click(removeOpener);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove" })[0]).toHaveFocus());

    const renameOpener = screen.getAllByRole("button", { name: "Rename" })[0];
    renameOpener.focus();
    fireEvent.click(renameOpener);
    const renameInput = screen.getByRole("textbox", { name: "Rename: Crypto" });
    fireEvent.change(renameInput, { target: { value: "Cryptocurrencies" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Rename" })[0]).toHaveFocus());

    fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0]);
    const mergeInput = screen.getByRole("textbox", { name: "Rename: Crypto" });
    fireEvent.change(mergeInput, { target: { value: "Cryptocurrencies" } });
    fireEvent.keyDown(mergeInput, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "New asset class…" })).toHaveFocus()
    );

    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "New asset class…" })).toHaveFocus()
    );
    view.unmount();
  });

  it("focuses the safe refresh-all action and restores the opener on Escape", async () => {
    const refreshAllFxRates = vi.fn().mockResolvedValue(undefined);
    render(
      <FxRatesCard
        snap={snapshot()}
        snapIdx={0}
        refreshFxRates={vi.fn()}
        refreshAllFxRates={refreshAllFxRates}
        snapshotCount={2}
        fxLoading={false}
        fxRefreshProgress={null}
        privacy={false}
      />
    );
    const opener = screen.getByRole("button", { name: "Refresh all" });
    opener.focus();
    fireEvent.click(opener);

    expect(
      screen.getByRole("button", { name: "Cancel refresh of all snapshot FX rates" })
    ).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh all" })).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: "Refresh all" }));
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm refresh of all snapshot FX rates" })
      );
      await Promise.resolve();
    });
    expect(refreshAllFxRates).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh all" })).toHaveFocus());
  });
});
