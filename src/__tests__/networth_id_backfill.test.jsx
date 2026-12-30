import { StrictMode, useState } from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig";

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

function legacyConfigWithoutAccountIds() {
  return {
    baseCurrency: "EUR",
    displayCurrencies: ["EUR", "BRL"],
    availableTags: [],
    groupTagWeights: {},
    availableAssetClasses: ["Stocks"],
    snapshots: [
      {
        id: "snap-1",
        date: "2026-05-01",
        label: "01/05/2026",
        totals: { EUR: 300, BRL: 0 },
        persons: {},
        fxRates: {},
        cashflows: [],
        categoryAssetClasses: {},
        accounts: [
          {
            person: "Alex",
            category: "Broker",
            name: "IBKR",
            baseCurrency: "EUR",
            cash: 0,
            cashCurrency: "EUR",
            EUR: 100,
            BRL: 0,
            tags: [],
            assetClasses: [{ name: "Stocks", target: 100, holdings: [] }],
          },
          {
            person: "Alex",
            category: "Broker",
            name: "Trade Republic",
            baseCurrency: "EUR",
            cash: 0,
            cashCurrency: "EUR",
            EUR: 200,
            BRL: 0,
            tags: [],
            assetClasses: [{ name: "Stocks", target: 100, holdings: [] }],
          },
        ],
      },
    ],
  };
}

function ExpansionHarness() {
  const config = useNetWorthConfig();
  const [expandedAccountId, setExpandedAccountId] = useState(null);
  const accounts = config.cfg.snapshots?.[0]?.accounts || [];

  return (
    <div>
      {accounts.map((acct, idx) => {
        const expanded = expandedAccountId === acct.id;
        return (
          <section key={idx}>
            <output data-testid={`acct-id-${idx}`}>{acct.id || ""}</output>
            <button
              type="button"
              data-testid={`toggle-${idx}`}
              aria-expanded={expanded}
              onClick={() => setExpandedAccountId(expanded ? null : acct.id)}
            >
              {acct.name}
            </button>
            {expanded && <div data-testid={`detail-${idx}`}>{acct.name} detail</div>}
          </section>
        );
      })}
    </div>
  );
}

beforeEach(() => {
  cleanup();
  installLocalStorage();
});

describe("Net Worth account/class ID backfill", () => {
  it("persists missing account/class IDs and expansion matches only the clicked account", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(legacyConfigWithoutAccountIds()));

    const first = render(<ExpansionHarness />);

    await waitFor(() => {
      expect(first.getByTestId("acct-id-0")).toHaveTextContent("legacy-account:snap-1:0");
      expect(first.getByTestId("acct-id-1")).toHaveTextContent("legacy-account:snap-1:1");
    });

    const stored = JSON.parse(localStorage.getItem("meridian:networth"));
    expect(stored.schemaVersion).toBe(1);
    const accounts = stored.snapshots[0].accounts;
    expect(accounts[0].id).toBe("legacy-account:snap-1:0");
    expect(accounts[1].id).toBe("legacy-account:snap-1:1");
    expect(accounts[0].id).not.toBe(accounts[1].id);
    expect(accounts[0].assetClasses[0].id).toBe("legacy-asset-class:legacy-account:snap-1:0:0");
    expect(accounts[1].assetClasses[0].id).toBe("legacy-asset-class:legacy-account:snap-1:1:0");

    fireEvent.click(first.getByTestId("toggle-0"));
    expect(first.getByTestId("toggle-0")).toHaveAttribute("aria-expanded", "true");
    expect(first.getByTestId("toggle-1")).toHaveAttribute("aria-expanded", "false");
    expect(first.getByTestId("detail-0")).toBeInTheDocument();
    expect(first.queryByTestId("detail-1")).toBeNull();

    const idsAfterFirstMount = accounts.map((acct) => ({
      accountId: acct.id,
      classId: acct.assetClasses[0].id,
    }));

    first.unmount();
    const second = render(<ExpansionHarness />);

    await waitFor(() => {
      expect(second.getByTestId("acct-id-0").textContent).toBe(idsAfterFirstMount[0].accountId);
      expect(second.getByTestId("acct-id-1").textContent).toBe(idsAfterFirstMount[1].accountId);
    });

    const storedAfterSecondMount = JSON.parse(localStorage.getItem("meridian:networth"));
    expect(
      storedAfterSecondMount.snapshots[0].accounts.map((acct) => ({
        accountId: acct.id,
        classId: acct.assetClasses[0].id,
      }))
    ).toEqual(idsAfterFirstMount);
  });

  it("does not double-generate legacy IDs under React StrictMode", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(legacyConfigWithoutAccountIds()));

    const view = render(
      <StrictMode>
        <ExpansionHarness />
      </StrictMode>
    );

    await waitFor(() => {
      expect(view.getByTestId("acct-id-0")).toHaveTextContent("legacy-account:snap-1:0");
      expect(view.getByTestId("acct-id-1")).toHaveTextContent("legacy-account:snap-1:1");
    });

    const stored = JSON.parse(localStorage.getItem("meridian:networth"));
    const accounts = stored.snapshots[0].accounts;
    const allIds = [
      ...accounts.map((a) => a.id),
      ...accounts.flatMap((a) => a.assetClasses.map((c) => c.id)),
    ];
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(accounts.map((account) => account.id)).toEqual([
      "legacy-account:snap-1:0",
      "legacy-account:snap-1:1",
    ]);
  });
});
