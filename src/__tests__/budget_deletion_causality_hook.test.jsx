import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  useBudgetConfig,
  prepareBudgetPersistedBoundary,
} from "../features/budget/useBudgetConfig";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import {
  deleteBudgetLibraryPlacement,
  deleteBudgetLibraryDefinition,
  getBudgetLibraryDefinitionImpact,
  getBudgetLibraryView,
  getBudgetLibraryPlacementImpact,
  prepareBudgetLibrary,
} from "../features/budget/library";
import { validateBudgetConfig } from "../features/budget/schema";
import { mergeBudget } from "../features/budget/persistedMerge";
import { copy, datasetId, libraryFixture } from "./fixtures/budgetLibrary";

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(prepareBudgetLibrary(libraryFixture())));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});
const hook = () => renderHook(() => useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId));

it("a clean backup import is saved without inventing draft-only relationship history", () => {
  const { result, unmount } = hook();
  const backup = libraryFixture();
  backup.years[2026] = copy(backup.years[2025]);
  delete backup.years[2025];
  backup.years[2026].months[1].transactions = [];
  act(() => expect(result.current.importJSON(backup)).toBe(true));
  expect(result.current.isDirty).toBe(false);
  const imported = copy(result.current.cfg);
  expect(imported.years[2026].months[1].transactions).toEqual([]);
  unmount();
  const remounted = hook();
  expect(remounted.result.current.isDirty).toBe(false);
  expect(remounted.result.current.cfg.years).toEqual(imported.years);
});

it("Reset followed immediately by an edit never reuses discarded money or relationship evidence", () => {
  const { result } = hook();
  act(() => result.current.updateManualEntry(2025, 1, "Payroll", 9999));
  expect(result.current.cfg.years[2025].months[1].manualEntries.Payroll).toBe(9999);
  act(() => {
    result.current.resetDraft();
    result.current.upd("decimals", 2);
  });
  expect(result.current.cfg.years[2025].months[1].manualEntries.Payroll).toBe(1200);
  expect(result.current.cfg.decimals).toBe(2);
});

it("same-turn creation and retag retain both observations and an observed departure survives Save/remount", () => {
  const { result, unmount } = hook();
  const transaction = {
    ...copy(result.current.cfg.years[2025].months[1].transactions[0]),
    id: "late",
  };
  act(() => {
    result.current.addTransactions(2025, 1, [transaction], "synthetic-causality");
    result.current.updateTransaction(2025, 1, "late", { tag: "Payroll" });
  });
  expect(
    result.current.cfg.years[2025].deletionRelations.transactions
      .filter((tx) => tx.id === "late")
      .map((tx) => tx.itemId)
      .sort()
  ).toEqual(["groceries", "pay"]);
  const impact = getBudgetLibraryPlacementImpact(result.current.cfg, {
    year: 2025,
    kind: "item",
    id: "groceries",
  });
  act(() =>
    expect(
      result.current.libraryDeletePlacement(2025, "item", "groceries", {
        expectedImpact: impact.signature,
      }).deleted
    ).toBe(true)
  );
  act(() => expect(result.current.saveDraft()).toBe(true));
  unmount();
  const remounted = hook();
  expect(
    remounted.result.current.cfg.years[2025].months[1].transactions.map((tx) => [
      tx.id,
      tx.tagItemId,
      tx.amount,
    ])
  ).toEqual([["late", "pay", -25.75]]);
  expect(validateBudgetConfig(remounted.result.current.cfg, { allowLegacy: false })).toEqual([]);
});

function deletedBackup() {
  const original = prepareBudgetLibrary(libraryFixture());
  const request = { year: 2025, kind: "category", id: "food" };
  return deleteBudgetLibraryPlacement(original, request, {
    expectedImpact: getBudgetLibraryPlacementImpact(original, request).signature,
    timestamp: "2000-01-09T00:00:00.000Z",
  }).config;
}

it("backup adoption rebinds immutable deletion events before a later dirty file merge", () => {
  const backup = deletedBackup();
  const originalEventId = backup.deletionEvents[0].id;
  const stale = prepareBudgetLibrary(libraryFixture());
  stale.years[2025].groups[1].categories[0].items.push({
    id: "unseen",
    name: "Unseen",
    updatedAt: "2000-01-11T00:00:00.000Z",
  });
  stale.years[2025].months[1].transactions.push({
    ...copy(stale.years[2025].months[1].transactions[0]),
    id: "late",
    tag: "Unseen",
    tagItemId: "unseen",
    updatedAt: "2000-01-11T00:00:00.000Z",
  });
  const { result } = hook();
  act(() => expect(result.current.importJSON(backup)).toBe(true));
  const adopted = result.current.cfg;
  expect(adopted.deletionEvents[0].id).not.toBe(originalEventId);
  expect(adopted.deletionEvents[0].scope.incarnationId).toBe(adopted.years[2025].incarnationId);
  expect(adopted.years[2025].rowDeletionTombstones.food.causeIds).toEqual([
    adopted.deletionEvents[0].id,
  ]);
  act(() => result.current.updateManualEntry(2025, 1, "Payroll", 1300));
  act(() => expect(result.current.importJSON(stale, { mergeDirty: true })).toBe(true));
  expect(result.current.cfg.years[2025].months[1].transactions).toEqual([]);
  expect(result.current.cfg.years[2025].months[1].manualEntries.Payroll).toBe(1300);
  expect(result.current.cfg.years[2025].rowDeletionTombstones.unseen.kind).toBe("item");
  expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
});

it("blocks Save visibly on legacy ambiguity without changing the draft, cache or queue", async () => {
  const { result } = hook();
  const transaction = {
    ...copy(result.current.cfg.years[2025].months[1].transactions[0]),
    id: "late",
  };
  act(() => {
    result.current.addTransactions(2025, 1, [transaction], "synthetic-legacy-conflict");
    result.current.updateTransaction(2025, 1, "late", { tag: "Payroll" });
  });
  const legacy = deletedBackup();
  delete legacy.deletionEvents;
  for (const year of Object.values(legacy.years)) {
    delete year.deletionRelations;
    for (const barrier of Object.values(year.rowDeletionTombstones || {})) delete barrier.causeIds;
  }
  expect(validateBudgetConfig(legacy, { allowLegacy: false })).toEqual([]);
  await act(async () => {
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(legacy));
    window.dispatchEvent(
      new window.StorageEvent("storage", {
        key: PREVIEW_BUDGET_KEY,
        newValue: JSON.stringify(legacy),
      })
    );
  });
  const before = copy(result.current.cfg);
  const cache = localStorage.getItem(PREVIEW_BUDGET_KEY);
  const outbox = localStorage.getItem("meridian:pendingSync");
  act(() => expect(result.current.saveDraft()).toBe(false));
  expect(result.current.saveBlocker).toEqual({ kind: "deletion" });
  expect(result.current.cfg).toEqual(before);
  expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(cache);
  expect(localStorage.getItem("meridian:pendingSync")).toBe(outbox);
});

it.each([false, true])(
  "captures unmaterialized library identities before a new-year fork: rename=%s",
  (rename) => {
    const base = libraryFixture();
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(base));
    const definitionId = getBudgetLibraryView(base).placements.find(
      (entry) => entry.year === "2025" && entry.id === "groceries"
    ).definitionId;
    const removed = deleteBudgetLibraryDefinition(base, definitionId, {
      expectedImpact: getBudgetLibraryDefinitionImpact(base, definitionId).signature,
      timestamp: "2000-01-09T00:00:00.000Z",
    }).config;
    const { result } = hook();
    act(() => result.current.addYear(2026));
    act(() =>
      result.current.addTransactions(
        2026,
        1,
        [{ ...copy(base.years[2025].months[1].transactions[0]), id: "late", date: "2026-01-05" }],
        "synthetic-new-year"
      )
    );
    if (rename) act(() => result.current.renameItem(2026, "groceries", "Unseen fork"));
    const peer = result.current.cfg;
    expect(
      peer.years[2026].deletionRelations.rows.some(
        (row) => row.id === "groceries" && row.definitionId === definitionId
      )
    ).toBe(true);
    for (const merged of [mergeBudget(removed, peer), mergeBudget(peer, removed)]) {
      expect(merged.years[2026].months[1].transactions).toEqual([]);
      expect(merged.years[2026].rowDeletionTombstones.groceries.kind).toBe("item");
      expect(validateBudgetConfig(merged, { allowLegacy: false })).toEqual([]);
    }
  }
);

it.each(["numericYear", "foreignContext"])(
  "rejects inert deletion authority at raw ingress: %s",
  (variant) => {
    const backup = deletedBackup();
    if (variant === "numericYear") {
      backup.deletionEvents[0].scope.year = 2025;
      backup.deletionEvents[0].contexts[0].year = 2025;
    } else {
      backup.deletionEvents[0].contexts[0].incarnationId = "foreign";
      backup.deletionEvents[0].contexts[0].incarnationCreatedAt = "2000-01-10T00:00:00.000Z";
    }
    const original = copy(backup);
    expect(() => prepareBudgetPersistedBoundary(backup, backup)).toThrow(/deletion metadata/);
    expect(backup).toEqual(original);
  }
);
