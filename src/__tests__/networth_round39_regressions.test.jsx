import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }) => children,
  Droppable: ({ children }) =>
    children({ innerRef: () => {}, droppableProps: {}, placeholder: null }),
  Draggable: ({ children }) =>
    children(
      { innerRef: () => {}, draggableProps: { style: {} }, dragHandleProps: {} },
      { isDragging: false }
    ),
}));
vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));

import { applyLang, T } from "../i18n";
import NetWorthContent, { SnapshotNav } from "../features/networth/NetWorthContent";
import {
  snapshotDestructiveIdentitySet,
  useNetWorthConfig,
} from "../features/networth/useNetWorthConfig";
import { aggregateAccount } from "../features/networth/aggregateHoldings";
import { mergeNetWorth } from "../features/networth/persistedMerge";
import { installLocalStorage } from "./helpers/installLocalStorage";

const EMPTY_DIRTY_MAP = { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} };

function account(id, category, value) {
  return {
    id,
    person: "Demo",
    category,
    name: id,
    mode: "manual",
    baseCurrency: "EUR",
    manualBalances: { EUR: value },
    EUR: value,
    tags: [],
    assetClasses: [],
  };
}

function documentWith(accounts) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: [],
    groupTagWeights: {},
    snapshots: [
      {
        id: "snapshot-1",
        date: "2026-01-31",
        label: "31/01/2026",
        totals: { EUR: accounts.reduce((sum, item) => sum + item.EUR, 0) },
        persons: {},
        accounts,
        cashflows: [],
        fxRates: {},
        groupTags: {},
        groupTagWeights: {},
        categoryTags: {},
        categoryAssetClasses: {},
      },
    ],
  };
}

function contentConfig(document, replacementRevision, removeGroup = vi.fn()) {
  const snap = document.snapshots[0];
  return {
    cfg: document,
    replacementRevision,
    isDirty: false,
    dirtyMap: EMPTY_DIRTY_MAP,
    saveDraft: vi.fn(),
    resetDraft: vi.fn(),
    sortedSnapshots: [snap],
    latestSnapshot: snap,
    variations: [],
    annualSummaries: {},
    ytdChange: null,
    momChange: null,
    allTimeGrowth: null,
    returnsAnalytics: null,
    duplicateSnapshot: vi.fn(),
    updateSnapshot: vi.fn(),
    deleteSnapshot: vi.fn(),
    addCashflow: vi.fn(),
    updateCashflow: vi.fn(),
    removeCashflow: vi.fn(),
    addAccount: vi.fn(),
    updateAccount: vi.fn(),
    removeAccount: vi.fn(),
    removeGroup,
    removeCategory: vi.fn(),
    reorderAccounts: vi.fn(),
    moveAccount: vi.fn(),
    moveCategory: vi.fn(),
    updateAccountTags: vi.fn(),
    renameGroup: vi.fn(),
    renameCategory: vi.fn(),
    updateGroupTags: vi.fn(),
    updateCategoryTags: vi.fn(),
    setAccounts: vi.fn(),
    updateGroupTagWeight: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    updateAccountAssetClass: vi.fn(),
    updateCategoryAssetClass: vi.fn(),
    addAssetClass: vi.fn(),
    updateAssetClass: vi.fn(),
    removeAssetClass: vi.fn(),
    addHolding: vi.fn(),
    updateHolding: vi.fn(),
    removeHolding: vi.fn(),
    moveHolding: vi.fn(),
    applyIbkrImport: vi.fn(),
    updateAccountCash: vi.fn(),
    refreshFxRates: vi.fn(),
    refreshAllFxRates: vi.fn(),
    recomputeTotals: vi.fn(),
    exportJSON: vi.fn(),
    importJSON: vi.fn(),
  };
}

function content(document, replacementRevision, removeGroup) {
  return (
    <NetWorthContent
      config={contentConfig(document, replacementRevision, removeGroup)}
      viewingSnapshotIdx={0}
      setViewingSnapshotIdx={vi.fn()}
      fxLoading={false}
      privacy={false}
      aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
    />
  );
}

beforeEach(() => {
  installLocalStorage();
  applyLang("en");
});

afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("Round 39 replacement-bound destructive confirmations", () => {
  it("dismisses a group prompt when a same-identity replacement arrives", () => {
    const removeGroup = vi.fn();
    const original = documentWith([account("account-a", "Cash", 10)]);
    const replacement = documentWith([account("account-a", "Cash", 20)]);
    const view = render(content(original, 0, removeGroup));

    fireEvent.click(screen.getByRole("button", { name: T.netWorth.removeGroupConfirm }));
    expect(screen.getByRole("alertdialog", { name: T.netWorth.removeGroupConfirm })).toBeVisible();

    view.rerender(content(replacement, 1, removeGroup));

    expect(
      screen.queryByRole("alertdialog", { name: T.netWorth.removeGroupConfirm })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(T.netWorth.destructiveChangedRemotely);
    expect(removeGroup).not.toHaveBeenCalled();
  });

  it.each([
    ["group", (hook, revision) => hook.removeGroup("snapshot-1", "Demo", ["account-a"], revision)],
    [
      "category",
      (hook, revision) =>
        hook.removeCategory("snapshot-1", "Demo", "Cash", ["account-a"], revision),
    ],
  ])("rejects a stale %s deletion at the mutation boundary", (_kind, remove) => {
    const original = documentWith([account("account-a", "Cash", 10)]);
    localStorage.setItem("meridian:networth", JSON.stringify(original));
    const { result } = renderHook(() => useNetWorthConfig());
    const capturedRevision = result.current.replacementRevision;
    const replacement = documentWith([account("account-a", "Cash", 20)]);

    act(() => expect(result.current.importJSON(JSON.stringify(replacement))).toBe(true));
    let accepted;
    act(() => {
      accepted = remove(result.current, capturedRevision);
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots[0].accounts).toHaveLength(1);
    expect(result.current.cfg.snapshots[0].accounts[0].manualBalances.EUR).toBe(20);
  });

  it("dismisses a snapshot deletion prompt when a same-identity replacement arrives", () => {
    const original = documentWith([account("account-a", "Cash", 10)]);
    const replacement = documentWith([account("account-a", "Cash", 20)]);
    const deleteSnapshot = vi.fn();
    const view = render(
      <SnapshotNav
        snapshots={original.snapshots}
        viewingIdx={0}
        setViewingIdx={vi.fn()}
        dirtyMap={EMPTY_DIRTY_MAP}
        config={{
          cfg: original,
          replacementRevision: 0,
          duplicateSnapshot: vi.fn(),
          updateSnapshot: vi.fn(),
          deleteSnapshot,
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: T.netWorth.snapshotNav.delete }));
    expect(screen.getByRole("alertdialog")).toBeVisible();

    view.rerender(
      <SnapshotNav
        snapshots={replacement.snapshots}
        viewingIdx={0}
        setViewingIdx={vi.fn()}
        dirtyMap={EMPTY_DIRTY_MAP}
        config={{
          cfg: replacement,
          replacementRevision: 1,
          duplicateSnapshot: vi.fn(),
          updateSnapshot: vi.fn(),
          deleteSnapshot,
        }}
      />
    );

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(T.netWorth.snapshotNav.changedRemotely);
    expect(deleteSnapshot).not.toHaveBeenCalled();
  });

  it("rejects a stale snapshot deletion at the mutation boundary", () => {
    const original = documentWith([account("account-a", "Cash", 10)]);
    localStorage.setItem("meridian:networth", JSON.stringify(original));
    const { result } = renderHook(() => useNetWorthConfig());
    const capturedRevision = result.current.replacementRevision;
    const capturedIdentities = snapshotDestructiveIdentitySet(result.current.cfg.snapshots[0]);
    const replacement = documentWith([account("account-a", "Cash", 20)]);

    act(() => expect(result.current.importJSON(JSON.stringify(replacement))).toBe(true));
    let accepted;
    act(() => {
      accepted = result.current.deleteSnapshot("snapshot-1", capturedIdentities, capturedRevision);
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots).toHaveLength(1);
    expect(result.current.cfg.snapshots[0].accounts[0].manualBalances.EUR).toBe(20);
  });

  it.each([
    ["group", (hook, revision) => hook.removeGroup("snapshot-1", "Demo", ["account-a"], revision)],
    [
      "category",
      (hook, revision) =>
        hook.removeCategory("snapshot-1", "Demo", "Cash", ["account-a"], revision),
    ],
  ])("truthfully rejects a queued-overlap %s deletion", (_kind, remove) => {
    const original = documentWith([account("account-a", "Cash", 10)]);
    localStorage.setItem("meridian:networth", JSON.stringify(original));
    const { result } = renderHook(() => useNetWorthConfig());
    const revision = result.current.replacementRevision;
    let accepted;

    act(() => {
      result.current.addAccount(0, account("account-b", "Cash", 20));
      accepted = remove(result.current, revision);
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots[0].accounts.map((item) => item.id)).toEqual([
      "account-a",
      "account-b",
    ]);
  });

  it("truthfully rejects a queued-overlap snapshot deletion", () => {
    const original = documentWith([account("account-a", "Cash", 10)]);
    localStorage.setItem("meridian:networth", JSON.stringify(original));
    const { result } = renderHook(() => useNetWorthConfig());
    const revision = result.current.replacementRevision;
    const identities = snapshotDestructiveIdentitySet(result.current.cfg.snapshots[0]);
    let accepted;

    act(() => {
      result.current.addAccount(0, account("account-b", "Cash", 20));
      accepted = result.current.deleteSnapshot("snapshot-1", identities, revision);
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots[0].accounts.map((item) => item.id)).toEqual([
      "account-a",
      "account-b",
    ]);
  });
});

describe("Account value edit without FX", () => {
  it("keeps the typed draft open until the user cancels it", () => {
    const document = {
      ...documentWith([account("account-a", "Cash", 10)]),
      displayCurrencies: ["EUR", "USD"],
    };
    const props = contentConfig(document, 0);
    render(
      <NetWorthContent
        config={props}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      />
    );
    const editor = () => screen.getByRole("textbox", { name: "EUR: account-a" });

    fireEvent.click(screen.getByRole("button", { name: "EUR: account-a" }));
    fireEvent.change(editor(), { target: { value: "36" } });
    fireEvent.keyDown(editor(), { key: "Enter" });

    expect(props.updateAccount).not.toHaveBeenCalled();
    expect(editor()).toHaveValue("36");
    expect(
      screen.getByText(T.netWorth.accountTree.currencyCommitBlocked.replace("{pairs}", "EUR/USD"))
    ).toBeVisible();

    fireEvent.blur(editor());
    expect(editor()).toHaveValue("36");

    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "EUR: account-a" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "EUR: account-a" })).toHaveFocus();
    expect(props.updateAccount).not.toHaveBeenCalled();
  });
});

describe("Account value edit in another currency", () => {
  const document = (costBasis, baseCurrency, fxRates) => {
    const cfg = {
      ...documentWith([{ ...account("account-a", "Cash", 10000), costBasis, baseCurrency }]),
      displayCurrencies: ["EUR", "BRL"],
    };
    cfg.snapshots[0].fxRates = fxRates;
    return cfg;
  };
  const quote = (rate) => ({ rate, date: "2026-01-31", requestedDate: "2026-01-31" });
  const editBalance = (props) => {
    render(
      <NetWorthContent
        config={props}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "BRL: account-a" }));
    const editor = screen.getByRole("textbox", { name: "BRL: account-a" });
    fireEvent.change(editor, { target: { value: "60000" } });
    fireEvent.keyDown(editor, { key: "Enter" });
  };

  it.each(["EUR", undefined])("keeps the cost basis and the P/L with base %s", (baseCurrency) => {
    const fxRates = { "EUR/BRL": quote(6) };
    const cfg = document(8000, baseCurrency, fxRates);
    const props = contentConfig(cfg, 0);
    editBalance(props);

    const patch = props.updateAccount.mock.calls[0][2];
    const updated = { ...cfg.snapshots[0].accounts[0], ...patch };
    expect(aggregateAccount(updated, "EUR", fxRates)).toMatchObject({
      value: 10000,
      costBasis: 8000,
      pl: 2000,
    });
  });

  it("stops when no rate can convert the cost basis", () => {
    const props = contentConfig(document(8000, "USD", { "EUR/BRL": quote(6) }), 0);
    editBalance(props);

    expect(props.updateAccount).not.toHaveBeenCalled();
    expect(
      screen.getByText(T.netWorth.accountTree.currencyCommitBlocked.replace("{pairs}", "BRL/USD"))
    ).toBeVisible();
  });
});

describe("Snapshot delete with cashflows", () => {
  const flow = { id: "deposit", date: "2026-02-15", amount: 10000, currency: "EUR", owner: "Demo" };
  const snapshot = (id, date, value, cashflows = []) => {
    const [year, month, day] = date.split("-");
    return {
      ...documentWith([account(`account-${id}`, "Cash", value)]).snapshots[0],
      id,
      date,
      label: `${day}/${month}/${year}`,
      cashflows,
    };
  };
  const open = (februaryFlow = flow) => {
    const cfg = {
      ...documentWith([]),
      snapshots: [
        snapshot("jan", "2026-01-31", 100000),
        snapshot("feb", "2026-02-28", 110000, [februaryFlow]),
        snapshot("mar", "2026-03-31", 111000),
      ],
    };
    localStorage.setItem("meridian:networth", JSON.stringify(cfg));
    return renderHook(() => useNetWorthConfig());
  };
  const remove = (result, id) => {
    const target = result.current.cfg.snapshots.find((item) => item.id === id);
    let accepted;
    act(() => {
      accepted = result.current.deleteSnapshot(
        id,
        snapshotDestructiveIdentitySet(target),
        result.current.replacementRevision
      );
    });
    return accepted;
  };

  it("moves the deposit into the next period, so it is not a gain", () => {
    const { result } = open();
    const before = JSON.parse(JSON.stringify(result.current.cfg));
    const xirr = result.current.returnsAnalytics.xirr.rate;

    expect(remove(result, "feb")).toBe(true);

    const after = result.current.cfg;
    expect(after.snapshots.map((item) => item.id)).toEqual(["jan", "mar"]);
    expect(after.snapshots[1].cashflows).toEqual([expect.objectContaining(flow)]);
    const modifiedDietz = 1000 / (100000 + (10000 * 44) / 59);
    expect(result.current.returnsAnalytics.twrCum).toBeCloseTo(modifiedDietz, 9);
    expect(result.current.returnsAnalytics.xirr.rate).toBeCloseTo(xirr, 9);
    for (const merged of [mergeNetWorth(after, before), mergeNetWorth(before, after)]) {
      expect(merged.snapshots.map((item) => item.id)).toEqual(["jan", "mar"]);
      expect(merged.snapshots[1].cashflows.map((item) => item.id)).toEqual(["deposit"]);
    }
  });

  it("removes the deposit with the latest snapshot", () => {
    const { result } = open();
    expect(remove(result, "mar")).toBe(true);
    expect(remove(result, "feb")).toBe(true);
    expect(result.current.cfg.snapshots.map((item) => item.cashflows)).toEqual([[]]);
  });

  it("keeps the snapshot while one of its cashflows is outside its period", () => {
    const { result } = open({ ...flow, date: "2026-03-15" });
    expect(remove(result, "feb")).toBe(false);
    expect(remove(result, "jan")).toBe(false);
    expect(result.current.cfg.snapshots.map((item) => item.id)).toEqual(["jan", "feb", "mar"]);
  });

  it("keeps the first snapshot while the next one has cashflows", () => {
    const { result } = open();
    expect(remove(result, "jan")).toBe(false);
    expect(result.current.returnsAnalytics.twrCum).not.toBeNull();
  });
});
