import { act, render, renderHook, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  assetClassMutationIdentitySet,
  assetClassKey,
  canonicalAssetClassName,
  useNetWorthConfig,
} from "../features/networth/useNetWorthConfig";
import { installLocalStorage } from "./helpers/installLocalStorage";
import NetWorthSidebar from "../features/networth/NetWorthSidebar";
import { categoryIdentityKey } from "../features/networth/hierarchyIdentity";
import { ibkrPositionFingerprint } from "../features/networth/ibkr/planIdentity";

const KEY = "meridian:networth";

const cfg = (patch = {}) => ({
  baseCurrency: "EUR",
  displayCurrencies: ["EUR", "BRL"],
  snapshots: [],
  availableTags: [],
  groupTagWeights: {},
  availableAssetClasses: [],
  ...patch,
});

const snapshot = (patch = {}) => ({
  id: "snap-1",
  date: "2026-01-31",
  label: "31/01/2026",
  totals: { EUR: 0, BRL: 0 },
  persons: {},
  fxRates: {},
  accounts: [],
  cashflows: [],
  categoryAssetClasses: {},
  ...patch,
});

function seedAndMount(data) {
  installLocalStorage();
  localStorage.setItem(KEY, JSON.stringify(data));
  return renderHook(() => useNetWorthConfig());
}

function confirmationFor(result, names) {
  return [
    assetClassMutationIdentitySet(result.current.cfg, names),
    result.current.replacementRevision,
  ];
}

async function saveAndPeek(result) {
  await act(async () => {
    result.current.saveDraft();
  });
  return JSON.parse(localStorage.getItem(KEY));
}

beforeEach(() => {
  installLocalStorage();
});

describe("Net Worth asset-class global pool", () => {
  it("1. canonicalAssetClassName resolves case variants to the existing display form", () => {
    expect(canonicalAssetClassName("nasdaq100", ["NASDAQ100"])).toBe("NASDAQ100");
    expect(canonicalAssetClassName("NASDAQ100", ["NASDAQ100"])).toBe("NASDAQ100");
  });

  it("2. canonicalAssetClassName collapses whitespace and is case-insensitive", () => {
    expect(canonicalAssetClassName("  NASDAQ  100  ", ["NASDAQ 100"])).toBe("NASDAQ 100");
    expect(canonicalAssetClassName("  fresh   thing  ", [])).toBe("fresh thing");
  });

  it("3. addAvailableAssetClass dedups case-insensitively (preserves first-write casing)", async () => {
    const { result } = seedAndMount(cfg({ availableAssetClasses: ["NASDAQ100"] }));
    await act(async () => {
      result.current.addAvailableAssetClass("nasdaq100");
    });
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toEqual(["NASDAQ100"]);
  });

  it("4. addAvailableAssetClass cleans whitespace before insertion", async () => {
    const { result } = seedAndMount(cfg({ availableAssetClasses: [] }));
    await act(async () => {
      result.current.addAvailableAssetClass("  Crypto   Currency  ");
    });
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toEqual(["Crypto Currency"]);
  });

  it("5. renameAvailableAssetClass cascades across snapshots", async () => {
    const data = cfg({
      availableAssetClasses: ["Stocks"],
      snapshots: [
        snapshot({
          id: "snap-a",
          categoryAssetClasses: { "Alex::Broker": "Stocks" },
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClass: "Stocks",
              assetClasses: [{ id: "cls-a", name: "Stocks", holdings: [] }],
            },
          ],
        }),
        snapshot({
          id: "snap-b",
          label: "28/02/2026",
          date: "2026-02-28",
          accounts: [
            {
              id: "acct-b",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClasses: [{ id: "cls-b", name: "Stocks", holdings: [] }],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);
    await act(async () => {
      result.current.renameAvailableAssetClass("Stocks", "Equities");
    });
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toEqual(["Equities"]);
    expect(stored.snapshots[0].accounts[0].assetClass).toBe("Equities");
    expect(stored.snapshots[0].accounts[0].assetClasses[0].name).toBe("Equities");
    expect(stored.snapshots[0].categoryAssetClasses[categoryIdentityKey("Alex", "Broker")]).toBe(
      "Equities"
    );
    expect(stored.snapshots[1].accounts[0].assetClasses[0].name).toBe("Equities");
  });

  it("6. removeAvailableAssetClass clears references but preserves holdings", async () => {
    const data = cfg({
      availableAssetClasses: ["Stocks"],
      snapshots: [
        snapshot({
          categoryAssetClasses: { "Alex::Broker": "Stocks" },
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClass: "Stocks",
              assetClasses: [
                {
                  id: "cls-a",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "AAPL",
                      qty: 10,
                      costBasis: 100,
                      currentValue: 200,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);
    await act(async () => {
      result.current.removeAvailableAssetClass("Stocks", ...confirmationFor(result, ["Stocks"]));
    });
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toEqual([]);
    expect(stored.snapshots[0].accounts[0].assetClass).toBeNull();
    expect(
      stored.snapshots[0].categoryAssetClasses[categoryIdentityKey("Alex", "Broker")]
    ).toBeUndefined();
    expect(stored.snapshots[0].accounts[0].assetClasses[0].name).toBe("");
    expect(stored.snapshots[0].accounts[0].assetClasses[0].holdings).toHaveLength(1);
    expect(stored.snapshots[0].accounts[0].assetClasses[0].holdings[0].ticker).toBe("AAPL");
  });

  it("7. mergeAvailableAssetClasses moves holdings + rewrites references to the target", async () => {
    const data = cfg({
      availableAssetClasses: ["Crypto", "Cryptocurrencies"],
      snapshots: [
        snapshot({
          categoryAssetClasses: { "Alex::Broker": "Crypto" },
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClass: "Crypto",
              assetClasses: [
                {
                  id: "cls-src",
                  name: "Crypto",
                  holdings: [
                    {
                      id: "h-src",
                      ticker: "BTC",
                      qty: 1,
                      costBasis: 30000,
                      currentValue: 40000,
                      currency: "EUR",
                    },
                  ],
                },
                {
                  id: "cls-tgt",
                  name: "Cryptocurrencies",
                  holdings: [
                    {
                      id: "h-tgt",
                      ticker: "ETH",
                      qty: 5,
                      costBasis: 5000,
                      currentValue: 10000,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);
    await act(async () => {
      result.current.mergeAvailableAssetClasses(
        "Crypto",
        "Cryptocurrencies",
        ...confirmationFor(result, ["Crypto", "Cryptocurrencies"])
      );
    });
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toEqual(["Cryptocurrencies"]);
    expect(stored.snapshots[0].accounts[0].assetClass).toBe("Cryptocurrencies");
    expect(stored.snapshots[0].categoryAssetClasses[categoryIdentityKey("Alex", "Broker")]).toBe(
      "Cryptocurrencies"
    );
    expect(stored.snapshots[0].accounts[0].assetClasses).toHaveLength(1);
    expect(stored.snapshots[0].accounts[0].assetClasses[0].name).toBe("Cryptocurrencies");
    const tickers = stored.snapshots[0].accounts[0].assetClasses[0].holdings.map((h) => h.ticker);
    expect(tickers).toContain("BTC");
    expect(tickers).toContain("ETH");
  });

  it("preserves portfolio-level percentage targets when merging configured classes", async () => {
    const data = cfg({
      availableAssetClasses: ["Crypto", "Cryptocurrencies"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              targetMode: "pct",
              assetClasses: [
                {
                  id: "cls-src",
                  name: "Crypto",
                  target: 40,
                  holdings: [{ id: "h-src", ticker: "BTC", target: 100 }],
                },
                {
                  id: "cls-tgt",
                  name: "Cryptocurrencies",
                  target: 60,
                  holdings: [{ id: "h-tgt", ticker: "ETH", target: 100 }],
                },
              ],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);

    await act(async () => {
      result.current.mergeAvailableAssetClasses(
        "Crypto",
        "Cryptocurrencies",
        ...confirmationFor(result, ["Crypto", "Cryptocurrencies"])
      );
    });

    const stored = await saveAndPeek(result);
    const merged = stored.snapshots[0].accounts[0].assetClasses[0];
    expect(merged.target).toBe(100);
    expect(
      Object.fromEntries(merged.holdings.map((holding) => [holding.ticker, holding.target]))
    ).toEqual({ ETH: 60, BTC: 40 });
  });

  it("adds absolute class and holding targets when merging cash-mode classes", async () => {
    const data = cfg({
      availableAssetClasses: ["Source", "Target"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-a",
              targetMode: "cash",
              assetClasses: [
                {
                  id: "cls-src",
                  name: "Source",
                  target: 400,
                  holdings: [{ id: "h-src", ticker: "SRC", target: 400 }],
                },
                {
                  id: "cls-tgt",
                  name: "Target",
                  target: 600,
                  holdings: [{ id: "h-tgt", ticker: "TGT", target: 600 }],
                },
              ],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);

    await act(async () => {
      result.current.mergeAvailableAssetClasses(
        "Source",
        "Target",
        ...confirmationFor(result, ["Source", "Target"])
      );
    });

    const stored = await saveAndPeek(result);
    const merged = stored.snapshots[0].accounts[0].assetClasses[0];
    expect(merged.target).toBe(1000);
    expect(
      Object.fromEntries(merged.holdings.map((holding) => [holding.ticker, holding.target]))
    ).toEqual({ TGT: 600, SRC: 400 });
  });

  it("refuses an ambiguous zero-weight percentage merge without changing the draft", () => {
    const data = cfg({
      availableAssetClasses: ["Source", "Target"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-a",
              targetMode: "pct",
              assetClasses: [
                {
                  id: "cls-src",
                  name: "Source",
                  target: 0,
                  holdings: [{ id: "h-src", ticker: "SRC", target: 100 }],
                },
                {
                  id: "cls-tgt",
                  name: "Target",
                  target: 0,
                  holdings: [{ id: "h-tgt", ticker: "TGT", target: 100 }],
                },
              ],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);

    let outcome;
    act(() => {
      outcome = result.current.mergeAvailableAssetClasses(
        "Source",
        "Target",
        ...confirmationFor(result, ["Source", "Target"])
      );
    });

    expect(outcome).toMatchObject({ ok: false, reason: "ambiguous_zero_target" });
    expect(result.current.cfg.availableAssetClasses).toEqual(["Source", "Target"]);
    expect(result.current.cfg.snapshots[0].accounts[0].assetClasses).toHaveLength(2);
  });

  it("refuses to normalize a legacy-invalid target graph during merge", () => {
    const data = cfg({
      availableAssetClasses: ["Source", "Target"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-a",
              targetMode: "pct",
              assetClasses: [
                {
                  id: "cls-src",
                  name: "Source",
                  target: 120,
                  holdings: [{ id: "h-src", ticker: "SRC", target: 100 }],
                },
                {
                  id: "cls-tgt",
                  name: "Target",
                  target: 0,
                  holdings: [],
                },
              ],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);

    let outcome;
    act(() => {
      outcome = result.current.mergeAvailableAssetClasses(
        "Source",
        "Target",
        ...confirmationFor(result, ["Source", "Target"])
      );
    });

    expect(outcome).toMatchObject({ ok: false, reason: "invalid_target_graph" });
    expect(result.current.cfg.availableAssetClasses).toEqual(["Source", "Target"]);
  });

  it.each(["remove", "merge"])(
    "truthfully rejects a queued-overlap global class %s",
    (operation) => {
      const data = cfg({
        availableAssetClasses: ["Source", "Target"],
        snapshots: [snapshot()],
      });
      const { result } = seedAndMount(data);
      const names = operation === "remove" ? ["Source"] : ["Source", "Target"];
      const confirmation = confirmationFor(result, names);
      let outcome;

      act(() => {
        result.current.addAccount(0, {
          id: "acct-added",
          person: "Demo",
          category: "Broker",
          name: "Queued",
          mode: "manual",
          baseCurrency: "EUR",
          manualBalances: { EUR: 0 },
          tags: [],
          assetClass: "Source",
          assetClasses: [],
        });
        outcome =
          operation === "remove"
            ? result.current.removeAvailableAssetClass("Source", ...confirmation)
            : result.current.mergeAvailableAssetClasses("Source", "Target", ...confirmation);
      });

      if (operation === "remove") expect(outcome).toBe(false);
      else expect(outcome).toMatchObject({ ok: false, reason: "stale_confirmation" });
      expect(result.current.cfg.availableAssetClasses).toEqual(["Source", "Target"]);
      expect(result.current.cfg.snapshots[0].accounts[0].assetClass).toBe("Source");
    }
  );

  it("8. Mount migration dedups the pool and normalizes references", async () => {
    const data = cfg({
      availableAssetClasses: ["NASDAQ100", "nasdaq100", "S&P 500"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClasses: [{ id: "cls-a", name: "Nasdaq 100", holdings: [] }],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toContain("NASDAQ100");
    expect(stored.availableAssetClasses).not.toContain("nasdaq100");
    const acctClassName = stored.snapshots[0].accounts[0].assetClasses[0].name;
    expect(
      stored.availableAssetClasses.some((p) => assetClassKey(p) === assetClassKey(acctClassName))
    ).toBe(true);
  });

  it("9. Mount migration is idempotent (second mount produces no further changes)", async () => {
    const data = cfg({
      availableAssetClasses: ["NASDAQ100", "S&P 500"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClasses: [{ id: "cls-a", name: "NASDAQ100", holdings: [] }],
            },
          ],
        }),
      ],
    });
    const { result, unmount } = seedAndMount(data);
    const afterFirstMount = await saveAndPeek(result);
    unmount();
    const { result: result2 } = renderHook(() => useNetWorthConfig());
    const afterSecondMount = await saveAndPeek(result2);
    expect(afterSecondMount.availableAssetClasses).toEqual(afterFirstMount.availableAssetClasses);
    expect(afterSecondMount.snapshots[0].accounts[0].assetClasses[0].name).toBe(
      afterFirstMount.snapshots[0].accounts[0].assetClasses[0].name
    );
  });

  it("10. applyIbkrImport with a new class adds it to the global pool", async () => {
    const data = cfg({
      availableAssetClasses: [],
      snapshots: [
        snapshot({
          fxRates: { "EUR/BRL": { rate: 5, date: "2026-01-31" } },
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Empty IBKR",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClasses: [],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);
    await act(async () => {
      result.current.applyIbkrImport({
        matched: [],
        new: [
          {
            ticker: "AGG",
            currency: "USD",
            qty: 10,
            costBasis: 100,
            currentValue: 110,
            classChoice: { kind: "create", name: "Bonds" },
          },
        ],
        removed: [],
        cash: { amount: 0, currency: "USD" },
        trust: {
          provider: "ibkr",
          snapshotId: "snap-1",
          snapshotDate: "2026-01-31",
          accountId: "acct-a",
          positionsFingerprint: ibkrPositionFingerprint({ assetClasses: [] }, "USD"),
          providerAccountId: "U9000017",
          statementId: "c".repeat(64),
          statementDate: "2026-01-31",
          baseCurrency: "USD",
          expectedNav: 110,
          firstLinkConfirmed: true,
          parseComplete: true,
          reconciliationStatus: "ok",
        },
      });
    });
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toContain("Bonds");
    expect(stored.snapshots[0].accounts[0].assetClasses[0].name).toBe("Bonds");
  });

  it("12. Adding a name via the sidebar input invokes addAvailableAssetClass", () => {
    installLocalStorage();
    const calls = [];
    const config = {
      cfg: cfg({ availableAssetClasses: [] }),
      exportJSON: () => {},
      importJSON: () => true,
      upd: () => {},
      removeAvailableTag: () => {},
      addAvailableAssetClass: (name) => calls.push(["add", name]),
      renameAvailableAssetClass: () => {},
      removeAvailableAssetClass: () => {},
      mergeAvailableAssetClasses: () => {},
    };
    const { container } = render(
      <NetWorthSidebar
        config={config}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );
    const placeholder = "New asset class…";
    const input = Array.from(container.querySelectorAll("input")).find(
      (el) => el.getAttribute("placeholder") === placeholder
    );
    expect(input).toBeTruthy();
    fireEvent.change(input, { target: { value: "Crypto" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(calls).toEqual([["add", "Crypto"]]);
  });

  it("13. Remove uses a two-click inline confirm", () => {
    installLocalStorage();
    const calls = [];
    const config = {
      cfg: cfg({ availableAssetClasses: ["Stocks"] }),
      exportJSON: () => {},
      importJSON: () => true,
      upd: () => {},
      removeAvailableTag: () => {},
      addAvailableAssetClass: () => {},
      renameAvailableAssetClass: () => {},
      removeAvailableAssetClass: (name) => calls.push(["remove", name]),
      mergeAvailableAssetClasses: () => {},
    };
    const { container } = render(
      <NetWorthSidebar
        config={config}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );
    const removeBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.title === "Remove"
    );
    expect(removeBtn).toBeTruthy();
    fireEvent.click(removeBtn);
    expect(calls).toHaveLength(0);
    const confirmBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.title === "Confirm"
    );
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn);
    expect(calls).toEqual([["remove", "Stocks"]]);
  });

  it("14. Rename to a case/whitespace variant of another class triggers merge prompt", () => {
    installLocalStorage();
    const calls = [];
    const config = {
      cfg: cfg({ availableAssetClasses: ["Crypto", "Cryptocurrencies"] }),
      exportJSON: () => {},
      importJSON: () => true,
      upd: () => {},
      removeAvailableTag: () => {},
      addAvailableAssetClass: () => {},
      renameAvailableAssetClass: (a, b) => calls.push(["rename", a, b]),
      removeAvailableAssetClass: () => {},
      mergeAvailableAssetClasses: (a, b) => calls.push(["merge", a, b]),
    };
    const { container } = render(
      <NetWorthSidebar
        config={config}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );
    const renameBtns = Array.from(container.querySelectorAll("button")).filter(
      (b) => b.title === "Rename"
    );
    fireEvent.click(renameBtns[0]);
    const renameInput = container.querySelector("input[value='Crypto']");
    expect(renameInput).toBeTruthy();
    fireEvent.change(renameInput, { target: { value: "Cryptocurrencies" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(calls).toEqual([]);
    expect(container.textContent).toContain("Merge into Cryptocurrencies");
  });

  it("15. Confirming the merge prompt invokes mergeAvailableAssetClasses", () => {
    installLocalStorage();
    const calls = [];
    const config = {
      cfg: cfg({ availableAssetClasses: ["Crypto", "Cryptocurrencies"] }),
      exportJSON: () => {},
      importJSON: () => true,
      upd: () => {},
      removeAvailableTag: () => {},
      addAvailableAssetClass: () => {},
      renameAvailableAssetClass: () => {},
      removeAvailableAssetClass: () => {},
      mergeAvailableAssetClasses: (a, b) => calls.push(["merge", a, b]),
    };
    const { container } = render(
      <NetWorthSidebar
        config={config}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );
    const renameBtns = Array.from(container.querySelectorAll("button")).filter(
      (b) => b.title === "Rename"
    );
    fireEvent.click(renameBtns[0]);
    const renameInput = container.querySelector("input[value='Crypto']");
    fireEvent.change(renameInput, { target: { value: "Cryptocurrencies" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    const confirmBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.title === "Confirm"
    );
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn);
    expect(calls).toEqual([["merge", "Crypto", "Cryptocurrencies"]]);
  });

  it("keeps the merge confirmation open with an explicit error when targets are ambiguous", () => {
    const config = {
      cfg: cfg({ availableAssetClasses: ["Crypto", "Cryptocurrencies"] }),
      exportJSON: () => {},
      importJSON: () => true,
      upd: () => {},
      removeAvailableTag: () => {},
      addAvailableAssetClass: () => {},
      renameAvailableAssetClass: () => {},
      removeAvailableAssetClass: () => {},
      mergeAvailableAssetClasses: () => ({ ok: false, reason: "ambiguous_zero_target" }),
    };
    const { container } = render(
      <NetWorthSidebar
        config={config}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );
    const renameButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.title === "Rename"
    );
    fireEvent.click(renameButton);
    const renameInput = container.querySelector("input[value='Crypto']");
    fireEvent.change(renameInput, { target: { value: "Cryptocurrencies" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be merged/i);
    expect(container.textContent).toContain("Merge into Cryptocurrencies");
  });

  it("dismisses a global asset-class removal prompt after a same-identity replacement", () => {
    const baseConfig = {
      cfg: cfg({ availableAssetClasses: ["Stocks"] }),
      replacementRevision: 0,
      exportJSON: () => {},
      importJSON: () => true,
      upd: () => {},
      removeAvailableTag: () => {},
      addAvailableAssetClass: () => {},
      renameAvailableAssetClass: () => {},
      removeAvailableAssetClass: () => true,
      mergeAvailableAssetClasses: () => ({ ok: true }),
    };
    const view = render(
      <NetWorthSidebar
        config={baseConfig}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );

    const removeButton = Array.from(view.container.querySelectorAll("button")).find(
      (button) => button.title === "Remove"
    );
    fireEvent.click(removeButton);
    expect(screen.getByText("Remove? References clear.")).toBeVisible();

    view.rerender(
      <NetWorthSidebar
        config={{ ...baseConfig, cfg: { ...baseConfig.cfg }, replacementRevision: 1 }}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );

    expect(screen.queryByText("Remove? References clear.")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/changed while confirmation was open/i);
  });

  it.each([
    [
      "remove",
      ["Stocks"],
      (hook, identities, revision) =>
        hook.removeAvailableAssetClass("Stocks", identities, revision),
    ],
    [
      "merge",
      ["Stocks", "Bonds"],
      (hook, identities, revision) =>
        hook.mergeAvailableAssetClasses("Stocks", "Bonds", identities, revision),
    ],
  ])("rejects a stale global asset-class %s at the mutation boundary", (_kind, names, mutate) => {
    const original = cfg({ availableAssetClasses: ["Stocks", "Bonds"] });
    const { result } = seedAndMount(original);
    const capturedRevision = result.current.replacementRevision;
    const capturedIdentities = assetClassMutationIdentitySet(result.current.cfg, names);

    act(() => expect(result.current.importJSON({ ...original })).toBe(true));
    let outcome;
    act(() => {
      outcome = mutate(result.current, capturedIdentities, capturedRevision);
    });

    expect(outcome?.ok ?? outcome).toBe(false);
    expect(result.current.cfg.availableAssetClasses).toEqual(["Stocks", "Bonds"]);
  });

  it("gives the Net Worth currency settings distinct accessible names", () => {
    const config = {
      cfg: cfg(),
      exportJSON: () => {},
      importJSON: () => true,
      upd: () => {},
      removeAvailableTag: () => {},
      addAvailableAssetClass: () => {},
      renameAvailableAssetClass: () => {},
      removeAvailableAssetClass: () => {},
      mergeAvailableAssetClasses: () => {},
    };
    render(
      <NetWorthSidebar
        config={config}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
        aggregateColHandlers={{}}
      />
    );

    expect(screen.getByRole("textbox", { name: "Base Currency" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Display Currencies" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add display currency" })).toBeInTheDocument();
  });

  it("16. Persisted config has canonical availableAssetClasses after operations (no extra fields)", async () => {
    const data = cfg({
      availableAssetClasses: ["Stocks", "stocks"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-a",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              baseCurrency: "EUR",
              EUR: 0,
              BRL: 0,
              assetClasses: [{ id: "cls-a", name: "stocks", holdings: [] }],
            },
          ],
        }),
      ],
    });
    const { result } = seedAndMount(data);
    const stored = await saveAndPeek(result);
    expect(stored.availableAssetClasses).toEqual(["Stocks"]);
    const allowedKeys = new Set([
      "schemaVersion",
      "baseCurrency",
      "displayCurrencies",
      "snapshots",
      "availableTags",
      "groupTagWeights",
      "availableAssetClasses",
      "rebalanceThreshold",
      "snapshotTombstones",
      "_mergeMeta",
      "_meta",
      "fxFetchedAt",
    ]);
    for (const k of Object.keys(stored)) {
      expect(allowedKeys.has(k) || k.startsWith("_")).toBe(true);
    }
  });
});
