import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mergeNetWorth } from "../features/networth/persistedMerge";
import { InlineEditCell } from "../features/networth/NetWorthContent";
import { ThresholdInput } from "../features/networth/NetWorthSidebar";
import {
  assetClassEntries,
  buildAssetClassAllocation,
  buildAssetClassBreakdownData,
} from "../features/networth/assetClassAllocation";
import {
  entityChildSegments,
  entityIdentityPath,
  legacyEntityIdentityPath,
} from "../features/networth/entityIdentity";
import { tupleIdentityKey } from "../features/networth/hierarchyIdentity";
import {
  computeTotalEquity,
  projectNetWorthFinancialState,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";

function config(patch = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: [],
    groupTagWeights: {},
    snapshots: [],
    ...patch,
  };
}

function snapshot(patch = {}) {
  return {
    id: "s",
    date: "2026-01-31",
    label: "31/01/2026",
    accounts: [],
    cashflows: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    fxRates: {},
    ...patch,
  };
}

function manualAccount(id, assetClass, amount, patch = {}) {
  return {
    id,
    mode: "manual",
    person: "Synthetic",
    category: "Broker",
    name: id,
    baseCurrency: "EUR",
    assetClass,
    EUR: amount,
    assetClasses: [],
    ...patch,
  };
}

afterEach(cleanup);

describe("Net Worth round-nine material regressions", () => {
  it("keeps delimiter-bearing entity tuples injective and rejects ambiguous legacy metadata", () => {
    const snapshotSegments = [["snapshot", "s"]];
    const deletedAccountSegments = entityChildSegments(
      snapshotSegments,
      "account",
      "x/assetClass:y"
    );
    const siblingClassSegments = entityChildSegments(
      entityChildSegments(snapshotSegments, "account", "x"),
      "assetClass",
      "y"
    );
    expect(entityIdentityPath(deletedAccountSegments)).not.toBe(
      entityIdentityPath(siblingClassSegments)
    );
    expect(legacyEntityIdentityPath(deletedAccountSegments)).toBe(
      legacyEntityIdentityPath(siblingClassSegments)
    );

    const deletedAccount = manualAccount("x/assetClass:y", "Debt", 50);
    const siblingAccount = manualAccount("x", "", 100, {
      mode: undefined,
      assetClasses: [
        {
          id: "y",
          name: "Stocks",
          holdings: [
            {
              id: "h",
              ticker: "SYN",
              currency: "EUR",
              currentValue: 100,
              costBasis: 80,
              costBasisKnown: true,
            },
          ],
        },
      ],
    });
    const current = config({
      snapshots: [snapshot({ accounts: [siblingAccount] })],
      _mergeMeta: {
        entityTombstones: {
          [entityIdentityPath(deletedAccountSegments)]: "nwts:20",
        },
      },
    });
    const stale = config({
      snapshots: [snapshot({ accounts: [deletedAccount, siblingAccount] })],
      _mergeMeta: {
        entityFields: {
          [entityIdentityPath(deletedAccountSegments)]: { EUR: "nwts:10" },
        },
      },
    });

    const merged = mergeNetWorth(current, stale);
    expect(merged.snapshots[0].accounts.map((account) => account.id)).toEqual(["x"]);
    expect(merged.snapshots[0].accounts[0].assetClasses[0].id).toBe("y");
    expect(merged.snapshots[0].accounts[0].assetClasses[0].holdings[0].id).toBe("h");

    const ambiguous = JSON.parse(JSON.stringify(current));
    ambiguous._mergeMeta.entityTombstones = {
      [legacyEntityIdentityPath(deletedAccountSegments)]: "nwts:20",
    };
    expect(() => mergeNetWorth(ambiguous, stale)).toThrow("ambiguous legacy identity");

    const oneVisibleCandidate = config({
      snapshots: [snapshot({ accounts: [siblingAccount] })],
      _mergeMeta: {
        entityTombstones: {
          [legacyEntityIdentityPath(deletedAccountSegments)]: "nwts:20",
        },
      },
    });
    const sameLiveTree = config({
      snapshots: [snapshot({ accounts: [siblingAccount] })],
    });
    expect(() => mergeNetWorth(oneVisibleCandidate, sameLiveTree)).toThrow(
      "ambiguous legacy identity"
    );
  });

  it("rejects and refuses to trust structured FX without an observation day", () => {
    const quoteWithoutObservation = {
      rate: 99,
      pair: "USD/EUR",
      targetCurrency: "EUR",
      requestedDate: "2026-01-31",
    };
    const holdingAccount = {
      id: "account",
      person: "Synthetic",
      category: "Broker",
      name: "Broker",
      baseCurrency: "EUR",
      assetClasses: [
        {
          id: "class",
          name: "Stocks",
          holdings: [{ id: "holding", ticker: "SYN", currency: "USD", currentValue: 100 }],
        },
      ],
    };
    const raw = config({
      snapshots: [
        snapshot({
          accounts: [holdingAccount],
          fxRates: { "USD/EUR": quoteWithoutObservation },
        }),
      ],
    });

    expect(validateNetWorthPersistedConfig(raw)).toBe(false);
    const projected = projectNetWorthFinancialState(raw);
    expect(projected.snapshots[0].totals.EUR).toBeNull();
    expect(projected.snapshots[0].financialAvailability.currencies.EUR.available).toBe(false);

    const cashflowRaw = config({
      snapshots: [
        snapshot({
          id: "open",
          date: "2025-12-31",
          label: "31/12/2025",
        }),
        snapshot({
          id: "close",
          cashflows: [
            {
              id: "flow",
              date: "2026-01-15",
              amount: 100,
              currency: "USD",
              fxRate: { ...quoteWithoutObservation, requestedDate: "2026-01-15" },
            },
          ],
        }),
      ],
    });
    expect(validateNetWorthPersistedConfig(cashflowRaw)).toBe(false);
  });

  it("keeps user labels separate from residual, uncategorized, cash, and placeholder state", () => {
    const snap = snapshot({
      accounts: [
        manualAccount("named-uncategorized", "Uncategorized", 100),
        manualAccount("system-uncategorized", "", 50),
        {
          id: "named-cash",
          person: "Synthetic",
          category: "Broker",
          name: "Named cash class",
          baseCurrency: "EUR",
          assetClasses: [
            {
              id: "cash-class",
              name: "Cash",
              holdings: [{ id: "cash-holding", ticker: "SYN", currency: "EUR", currentValue: 80 }],
            },
            {
              id: "new-class",
              name: "New Class",
              holdings: [
                {
                  id: "new-holding",
                  ticker: "NEW",
                  currency: "EUR",
                  currentValue: 20,
                  costBasis: 20,
                  costBasisKnown: true,
                },
              ],
            },
          ],
        },
        {
          id: "system-cash",
          person: "Synthetic",
          category: "Broker",
          name: "Cash balance",
          baseCurrency: "EUR",
          cashCurrency: "EUR",
          cash: 40,
          cashKnown: true,
          assetClasses: [],
        },
      ],
    });
    const classData = buildAssetClassBreakdownData({
      snap,
      currencies: ["EUR"],
      baseCurrency: "EUR",
      labels: { uncategorized: "Uncategorized", cash: "Cash" },
    });
    const entries = assetClassEntries(classData);

    expect(entries.filter(([, data]) => data.name === "Uncategorized")).toHaveLength(2);
    expect(entries.filter(([, data]) => data.name === "Cash")).toHaveLength(2);
    expect(entries.some(([, data]) => data.name === "New Class")).toBe(true);
    expect(
      entries.find(([, data]) => data.name === "Cash" && data.kind === "user")[1].aggregate
        .costBasis
    ).toBeNull();
    expect(
      entries.find(([, data]) => data.name === "Cash" && data.kind === "cash")[1].aggregate
        .costBasis
    ).toBe(40);

    const ownershipSnapshot = snapshot({
      totals: { EUR: 1000 },
      accounts: [manualAccount("joint", "Stocks", 1000, { person: "Joint" })],
      groupTags: { Joint: ["Unassigned"] },
      groupTagWeights: { Joint: { Unassigned: 0.4 } },
    });
    expect(computeTotalEquity(ownershipSnapshot, {}, ["EUR"])).toEqual({
      Unassigned: { EUR: 400 },
    });
    const ownershipClasses = buildAssetClassBreakdownData({
      snap: ownershipSnapshot,
      currencies: ["EUR"],
      baseCurrency: "EUR",
    });
    const allocation = buildAssetClassAllocation({
      classData: ownershipClasses,
      snap: ownershipSnapshot,
      currency: "EUR",
      groupTagWeights: ownershipSnapshot.groupTagWeights,
    });
    expect(allocation.owners.find((owner) => owner.owner === "Unassigned").netTotal).toBe(400);
    expect(allocation.unassigned.netTotal).toBe(600);
  });

  it("rejects unsupported account modes and non-canonical rebalance thresholds", () => {
    expect(
      validateNetWorthPersistedConfig(
        config({ snapshots: [snapshot({ accounts: [manualAccount("a", "Stocks", 100)] })] })
      )
    ).toBe(true);
    expect(
      validateNetWorthPersistedConfig(
        config({
          snapshots: [
            snapshot({ accounts: [manualAccount("a", "Stocks", 100, { mode: "manul" })] }),
          ],
        })
      )
    ).toBe(false);
    expect(validateNetWorthPersistedConfig(config({ rebalanceThreshold: "12px" }))).toBe(false);
    expect(validateNetWorthPersistedConfig(config({ rebalanceThreshold: -1 }))).toBe(false);
    expect(validateNetWorthPersistedConfig(config({ rebalanceThreshold: 51 }))).toBe(false);
    expect(validateNetWorthPersistedConfig(config())).toBe(true);
  });

  it("removes an exact-value editor synchronously when privacy becomes active", () => {
    const props = {
      value: 123456.78,
      display: "€123,456.78",
      cellKey: "account-value",
      editingCell: { key: "account-value" },
      setEditingCell: vi.fn(),
      onCommit: vi.fn(),
    };
    const view = render(<InlineEditCell {...props} />);
    expect(screen.getByRole("textbox")).toHaveValue("123456.78");

    view.rerender(<InlineEditCell {...props} value={null} display="•••" disabled />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("123456.78");
    expect(document.body).toHaveTextContent("•••");
  });

  it("uses injective breakdown keys and rejects malformed threshold drafts", () => {
    expect(tupleIdentityKey("class-group", "A::B", "C")).not.toBe(
      tupleIdentityKey("class-group", "A", "B::C")
    );
    const onChange = vi.fn();
    render(<ThresholdInput value={0} onChange={onChange} />);
    fireEvent.doubleClick(screen.getByText("0"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "12junk" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the rebalance threshold inert while privacy is active", () => {
    const onChange = vi.fn();
    render(<ThresholdInput value={5} onChange={onChange} disabled />);
    const threshold = screen.getByText("5");
    expect(threshold).not.toHaveAttribute("role", "button");
    fireEvent.doubleClick(threshold);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
