import { createElement, useMemo } from "react";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectBudgetFxIssues,
  budgetFxIssueState,
  collectMissingBudgetFxRates,
  formatBudgetFxRate,
  makeBudgetFxRateEntry,
  mergeBudgetFxRatesByDate,
  nextBudgetFxMaturityAt,
  resolveBudgetFxRate,
} from "../features/budget/fxRates";
import {
  computeMonthValues,
  makeAcquiredBudgetFxRateEntry,
} from "../features/budget/useBudgetConfig";
import {
  seedCanonicalBudget,
  useCanonicalBudgetFixture as useBudgetConfig,
} from "./helpers/budgetHookFixture";
import { fetchFxRate } from "../utils/fetchFxRate";
import BudgetContent from "../features/budget/BudgetContent";
import { T } from "../i18n";

vi.mock("../utils/fetchFxRate", () => ({
  fetchFxRate: vi.fn(),
}));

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

function budgetWithTransactions(transactions, patch = {}) {
  return {
    baseCurrency: "EUR",
    fxRates: { "BRL/EUR": 0.5 },
    fxRatesByDate: {},
    decimals: 0,
    availableTags: [],
    tagHealthWarnings: [],
    imports: { appliedHashes: [] },
    yearTombstones: {},
    years: {
      2026: {
        type: "dynamic",
        groups: [
          {
            id: "expense-group",
            name: "Expenses",
            type: "expense",
            categories: [
              {
                id: "expense-category",
                name: "Everyday",
                items: [
                  { id: "groceries-item", name: "Groceries" },
                  { id: "cash-item", name: "Cash" },
                ],
              },
            ],
          },
        ],
        months: {
          2: {
            transactions,
            manualEntries: {},
            imports: [],
            importBatchTombstones: {},
          },
        },
      },
    },
    ...patch,
  };
}

describe("Budget dated FX rates", () => {
  beforeEach(() => {
    installLocalStorage();
    fetchFxRate.mockReset();
  });

  it("advances the shared reporting clock at local midnight without FX or network success", async () => {
    vi.useFakeTimers();
    const start = new Date(2025, 11, 31, 23, 59, 59);
    vi.setSystemTime(start);
    fetchFxRate.mockResolvedValue(null);
    seedCanonicalBudget(budgetWithTransactions([]));
    const { result, unmount } = renderHook(() => useBudgetConfig());
    try {
      expect(new Date(result.current.valuationTime).getFullYear()).toBe(2025);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1002);
      });
      expect(new Date(result.current.valuationTime).getFullYear()).toBe(2026);
      expect(result.current.valuationTime).toBeGreaterThan(start.getTime());
      expect(fetchFxRate).not.toHaveBeenCalled();
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("invalidates mounted memoized authority at UTC maturity even when refresh fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-04T23:59:59.000Z"));
    fetchFxRate.mockResolvedValue(null);
    const cfg = budgetWithTransactions(
      [{ id: "future", date: "2026-02-05", currency: "BRL", amount: -100, tag: "Groceries" }],
      {
        fxRatesByDate: {
          "BRL/EUR": {
            "2026-02-05": {
              rate: 0.17,
              date: "2026-02-04",
              fetchedAt: "2026-02-04T12:00:00.000Z",
              provisional: true,
            },
          },
        },
      }
    );
    seedCanonicalBudget(cfg);
    const { result, unmount } = renderHook(() => {
      const config = useBudgetConfig();
      const { getYearStats, getYearFxIssues } = config;
      const stats = useMemo(() => getYearStats(2026), [getYearStats]);
      const issues = useMemo(() => getYearFxIssues(2026), [getYearFxIssues]);
      return { stats, issues };
    });
    try {
      expect(result.current.issues).toEqual([]);
      expect(result.current.stats.totalExpenses[1]).toBe(-17);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1002);
      });
      expect(fetchFxRate).toHaveBeenCalled();
      expect(result.current.issues).toHaveLength(1);
      expect(result.current.stats.totalExpenses[1]).toBe(0);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it.each(["yearly", "monthly"])(
    "updates the mounted %s view at FX maturity while offline",
    async (view) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-04T23:59:59.000Z"));
      fetchFxRate.mockResolvedValue(null);
      seedCanonicalBudget(
        budgetWithTransactions(
          [{ id: "future", date: "2026-02-05", currency: "BRL", amount: -100, tag: "Groceries" }],
          {
            fxRatesByDate: {
              "BRL/EUR": {
                "2026-02-05": {
                  rate: 0.17,
                  date: "2026-02-04",
                  fetchedAt: "2026-02-04T12:00:00.000Z",
                  provisional: true,
                },
              },
            },
          }
        )
      );
      function MountedBudget() {
        return createElement(BudgetContent, {
          config: useBudgetConfig(),
          selectedYear: 2026,
          view,
          selectedMonth: 2,
          setSelectedYear: () => {},
          setView: () => {},
          setSelectedMonth: () => {},
        });
      }
      const { unmount } = render(createElement(MountedBudget));
      try {
        expect(screen.queryByText(T.budget.yearFxTotalsHidden)).not.toBeInTheDocument();
        if (view === "monthly")
          expect(
            screen.getByRole("rowheader", { name: "Groceries" }).parentElement
          ).toHaveTextContent("17.00");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1002);
        });
        if (view === "yearly")
          expect(screen.getByText(T.budget.yearFxTotalsHidden)).toBeInTheDocument();
        else {
          expect(
            screen.getAllByRole("status").some((element) => element.textContent.includes("BRL/EUR"))
          ).toBe(true);
          expect(
            screen
              .queryAllByRole("alert")
              .some((element) => element.textContent.includes("BRL/EUR"))
          ).toBe(false);
          expect(screen.queryByRole("rowheader", { name: "Groceries" })).not.toBeInTheDocument();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1005);
          });
          await act(async () => {
            await vi.advanceTimersByTimeAsync(2005);
          });
          expect(fetchFxRate).toHaveBeenCalledTimes(3);
          expect(
            screen.getAllByRole("alert").some((element) => element.textContent.includes("BRL/EUR"))
          ).toBe(true);
          expect(screen.queryByRole("rowheader", { name: "Groceries" })).not.toBeInTheDocument();
        }
      } finally {
        unmount();
        vi.useRealTimers();
      }
    }
  );

  it("distinguishes queued/retrying FX from exhausted failure without delaying invalid dates", () => {
    const issue = { pair: "BRL/EUR", date: "2026-02-05", reason: "missing_rate" };
    for (const attempts of [0, 1, 2]) {
      expect(budgetFxIssueState([issue], { "BRL/EUR|2026-02-05": { attempts } })).toEqual({
        pendingCount: 1,
        failedCount: 0,
      });
    }
    expect(budgetFxIssueState([issue], { "BRL/EUR|2026-02-05": { attempts: 3 } })).toEqual({
      pendingCount: 0,
      failedCount: 1,
    });
    expect(budgetFxIssueState([{ ...issue, reason: "missing_date" }])).toEqual({
      pendingCount: 0,
      failedCount: 1,
    });
    expect(budgetFxIssueState([])).toEqual({ pendingCount: 0, failedCount: 0 });
  });

  it("keeps valid low-unit FX provenance visibly nonzero", () => {
    expect(formatBudgetFxRate(0.000061234567, "en")).toBe("0.000061234567");
    expect(formatBudgetFxRate(0.165, "en")).toBe("0.1650");
    expect(formatBudgetFxRate(0.165, "pt-BR")).toBe("0,1650");
  });

  it("uses transaction-date FX rates for non-base transactions", () => {
    const values = computeMonthValues(
      {
        transactions: [
          {
            id: "brl-1",
            date: "2026-02-05",
            amount: 100,
            currency: "BRL",
            tag: "Groceries",
          },
          {
            id: "eur-1",
            date: "2026-02-05",
            amount: 10,
            currency: "EUR",
            tag: "Groceries",
          },
        ],
        manualEntries: {},
      },
      { "BRL/EUR": 0.5 },
      "EUR",
      {
        "BRL/EUR": {
          "2026-02-05": {
            rate: 0.18,
            date: "2026-02-04",
            fetchedAt: "2026-02-05T18:00:00.000Z",
          },
        },
      }
    );

    expect(values.Groceries).toBeCloseTo(28, 6);
  });

  it("does not fall back to the latest/static FX rate for dated transactions", () => {
    const values = computeMonthValues(
      {
        transactions: [
          {
            id: "brl-1",
            date: "2026-02-05",
            amount: 100,
            currency: "BRL",
            tag: "Groceries",
          },
        ],
        manualEntries: {},
      },
      { "BRL/EUR": 0.5 },
      "EUR",
      {}
    );

    expect(values.Groceries).toBeUndefined();
  });

  it("collects missing dated rates without treating flat rates as sufficient", () => {
    const cfg = budgetWithTransactions([
      {
        id: "brl-1",
        date: "2026-02-05",
        amount: 100,
        currency: "BRL",
        tag: "Groceries",
      },
      {
        id: "brl-2",
        date: "",
        amount: 10,
        currency: "BRL",
        tag: "Cash",
      },
    ]);

    expect(collectMissingBudgetFxRates(cfg)).toEqual([
      { pair: "BRL/EUR", from: "BRL", target: "EUR", date: "2026-02-05" },
    ]);
    expect(
      collectBudgetFxIssues(cfg)
        .map((issue) => issue.reason)
        .sort()
    ).toEqual(["missing_date", "missing_rate"]);
  });

  it("gates annual FX only for transactions that can affect live Budget items", () => {
    const common = {
      date: "2026-02-05",
      amount: -100,
      currency: "BRL",
    };
    const cfg = budgetWithTransactions([
      { ...common, id: "live", tag: "Groceries", tagItemId: "groceries-item" },
      { ...common, id: "deleted", tag: "Deleted", tagItemId: "deleted-item" },
      { ...common, id: "explicit-null", tag: "Groceries", tagItemId: null },
      { ...common, id: "untagged", tag: null },
      { ...common, id: "legacy-live", tag: "Cash" },
    ]);

    expect(collectBudgetFxIssues(cfg).map((issue) => issue.authorityRequired)).toEqual([
      true,
      true,
    ]);
    expect(
      collectBudgetFxIssues(cfg, Date.now(), { includeRepairOnly: true }).filter(
        (issue) => !issue.authorityRequired
      )
    ).toHaveLength(3);
  });

  it("auto-fetches missing Budget FX rates through the canonical dated endpoint", async () => {
    seedCanonicalBudget(
      budgetWithTransactions([
        {
          id: "brl-1",
          date: "2026-02-05",
          amount: 100,
          currency: "BRL",
          tag: "Groceries",
        },
      ])
    );
    fetchFxRate.mockResolvedValue({ rate: 0.18, date: "2026-02-04" });

    const { result } = renderHook(() => useBudgetConfig());

    await waitFor(() => {
      expect(result.current.cfg.fxRatesByDate?.["BRL/EUR"]?.["2026-02-05"]).toMatchObject({
        rate: 0.18,
        date: "2026-02-04",
      });
    });
    expect(fetchFxRate).toHaveBeenCalledWith(
      "BRL",
      "EUR",
      expect.objectContaining({
        date: "2026-02-05",
        signal: expect.any(Object),
      })
    );
  });

  it("keeps physical FX acquisition provenance separate from a future causal merge clock", () => {
    const cfg = budgetWithTransactions([]);
    cfg.years[2026].groups[0].updatedAt = "2026-08-10T00:05:00.000Z";

    const entry = makeAcquiredBudgetFxRateEntry(
      { rate: 0.18, date: "2026-08-07" },
      "2026-08-10",
      cfg,
      Date.parse("2026-08-09T23:59:59.000Z")
    );

    expect(entry).toMatchObject({
      fetchedAt: "2026-08-09T23:59:59.000Z",
      provisional: true,
    });
    expect(Date.parse(entry.updatedAt)).toBeGreaterThan(Date.parse("2026-08-10T00:05:00.000Z"));
  });

  it("rejects a dated FX observation after the requested as-of date", () => {
    expect(
      makeBudgetFxRateEntry(
        { rate: 0.18, date: "2026-02-06" },
        "2026-02-05T12:00:00.000Z",
        "2026-02-05"
      )
    ).toBeNull();
    expect(
      resolveBudgetFxRate(
        {},
        {
          "BRL/EUR": {
            "2026-02-05": {
              rate: 0.18,
              date: "2026-02-06",
              fetchedAt: "2026-02-05T12:00:00.000Z",
            },
          },
        },
        "BRL",
        "EUR",
        "2026-02-05"
      )
    ).toBeNull();
  });

  it("merges new dated FX entries by semantic clock and legacy entries by fetch clock", () => {
    const requestDate = "2026-08-10";
    const physicalNewer = {
      rate: 0.17,
      date: "2026-08-07",
      fetchedAt: "2026-08-09T12:00:00.000Z",
      updatedAt: "2026-08-09T10:00:00.000Z",
      provisional: true,
    };
    const semanticNewer = {
      rate: 0.18,
      date: "2026-08-07",
      fetchedAt: "2026-08-09T11:00:00.000Z",
      updatedAt: "2026-08-09T13:00:00.000Z",
      provisional: true,
    };
    const legacyOlder = { rate: 0.15, date: "2026-08-07", fetchedAt: "2026-08-09T08:00:00Z" };
    const legacyNewer = { rate: 0.16, date: "2026-08-07", fetchedAt: "2026-08-09T09:00:00Z" };

    for (const [left, right, expected] of [
      [physicalNewer, semanticNewer, semanticNewer],
      [semanticNewer, physicalNewer, semanticNewer],
      [legacyOlder, legacyNewer, legacyNewer],
      [legacyNewer, legacyOlder, legacyNewer],
    ]) {
      expect(
        mergeBudgetFxRatesByDate(
          { "BRL/EUR": { [requestDate]: left } },
          { "BRL/EUR": { [requestDate]: right } }
        )["BRL/EUR"][requestDate]
      ).toEqual(expected);
    }
  });

  it("resolves inverse dated pairs when that is the stored quote direction", () => {
    const fx = resolveBudgetFxRate(
      {},
      {
        "EUR/BRL": {
          "2026-02-05": {
            rate: 5,
            date: "2026-02-04",
            fetchedAt: "2026-02-05T18:00:00.000Z",
          },
        },
      },
      "BRL",
      "EUR",
      "2026-02-05",
      { requireDated: true }
    );

    expect(fx.rate).toBeCloseTo(0.2, 6);
    expect(fx.source).toBe("dated-inverse");
  });

  it("invalidates a provisional future quote when its request date matures", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-08-08T12:00:00Z"));
      const entry = makeBudgetFxRateEntry(
        { rate: 0.16, date: "2026-08-07" },
        "2026-08-08T12:00:00.000Z",
        "2026-08-10"
      );
      const cfg = budgetWithTransactions(
        [
          {
            id: "future-brl",
            date: "2026-08-10",
            amount: 100,
            currency: "BRL",
            tag: "Groceries",
          },
        ],
        { fxRatesByDate: { "BRL/EUR": { "2026-08-10": entry } } }
      );

      expect(entry.provisional).toBe(true);
      expect(nextBudgetFxMaturityAt({ "BRL/EUR": { "2026-08-10": entry } })).toBe(
        Date.parse("2026-08-10T00:00:00Z")
      );
      expect(resolveBudgetFxRate({}, cfg.fxRatesByDate, "BRL", "EUR", "2026-08-10")).not.toBeNull();

      vi.setSystemTime(new Date("2026-08-10T12:00:00Z"));
      expect(nextBudgetFxMaturityAt({ "BRL/EUR": { "2026-08-10": entry } })).toBeNull();
      expect(resolveBudgetFxRate({}, cfg.fxRatesByDate, "BRL", "EUR", "2026-08-10")).toBeNull();
      expect(collectMissingBudgetFxRates(cfg)).toEqual([
        { pair: "BRL/EUR", from: "BRL", target: "EUR", date: "2026-08-10" },
      ]);

      const mature = makeBudgetFxRateEntry(
        { rate: 0.17, date: "2026-08-10" },
        "2026-08-10T12:00:00.000Z",
        "2026-08-10"
      );
      expect(mature.provisional).toBe(false);
      expect(
        resolveBudgetFxRate({}, { "BRL/EUR": { "2026-08-10": mature } }, "BRL", "EUR", "2026-08-10")
          ?.rate
      ).toBe(0.17);
    } finally {
      vi.useRealTimers();
    }
  });

  it("derives provisional maturity when an external false flag contradicts fetch time", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-08-09T12:00:00Z"));
      const contradictory = {
        rate: 0.17,
        date: "2026-08-07",
        fetchedAt: "2026-08-09T10:00:00.000Z",
        provisional: false,
      };
      const legacyWithoutFlag = {
        rate: 0.16,
        date: "2026-08-07",
        fetchedAt: "2026-08-09T09:00:00.000Z",
      };
      const offsetLegacyWithoutFlag = {
        rate: 0.16,
        date: "2026-08-07",
        fetchedAt: "2026-08-10T00:30:00.000+02:00",
      };
      const dated = { "BRL/EUR": { "2026-08-10": contradictory } };

      expect(nextBudgetFxMaturityAt(dated)).toBe(Date.parse("2026-08-10T00:00:00Z"));
      expect(nextBudgetFxMaturityAt({ "EUR/BRL": { "2026-08-10": contradictory } })).toBe(
        Date.parse("2026-08-10T00:00:00Z")
      );
      expect(nextBudgetFxMaturityAt({ "BRL/EUR": { "2026-08-10": legacyWithoutFlag } })).toBe(
        Date.parse("2026-08-10T00:00:00Z")
      );
      expect(nextBudgetFxMaturityAt({ "BRL/EUR": { "2026-08-10": offsetLegacyWithoutFlag } })).toBe(
        Date.parse("2026-08-10T00:00:00Z")
      );

      const older = {
        rate: 0.15,
        date: "2026-08-07",
        fetchedAt: "2026-08-08T10:00:00.000Z",
        provisional: true,
      };
      for (const merged of [
        mergeBudgetFxRatesByDate(
          { "BRL/EUR": { "2026-08-10": older } },
          { "BRL/EUR": { "2026-08-10": contradictory } }
        ),
        mergeBudgetFxRatesByDate(
          { "BRL/EUR": { "2026-08-10": contradictory } },
          { "BRL/EUR": { "2026-08-10": older } }
        ),
      ]) {
        expect(nextBudgetFxMaturityAt(merged)).toBe(Date.parse("2026-08-10T00:00:00Z"));
      }

      vi.setSystemTime(new Date("2026-08-10T12:00:00Z"));
      expect(resolveBudgetFxRate({}, dated, "BRL", "EUR", "2026-08-10")).toBeNull();
      expect(
        resolveBudgetFxRate(
          {},
          { "EUR/BRL": { "2026-08-10": contradictory } },
          "BRL",
          "EUR",
          "2026-08-10"
        )
      ).toBeNull();

      const cfg = budgetWithTransactions(
        [
          {
            id: "future-brl",
            date: "2026-08-10",
            amount: 100,
            currency: "BRL",
            tag: "Groceries",
            tagItemId: "groceries-item",
          },
        ],
        { fxRatesByDate: dated }
      );
      expect(collectMissingBudgetFxRates(cfg)).toEqual([
        { pair: "BRL/EUR", from: "BRL", target: "EUR", date: "2026-08-10" },
      ]);

      const matureEarlierClose = {
        rate: 0.18,
        date: "2026-08-07",
        fetchedAt: "2026-08-10T10:00:00.000Z",
        provisional: false,
      };
      expect(
        resolveBudgetFxRate(
          {},
          { "BRL/EUR": { "2026-08-10": matureEarlierClose } },
          "BRL",
          "EUR",
          "2026-08-10"
        )?.rate
      ).toBe(0.18);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails flagless earlier observations closed when acquisition provenance is absent", () => {
    vi.useFakeTimers();
    try {
      const requestedDate = "2026-08-10";
      const maturity = Date.parse(`${requestedDate}T00:00:00Z`);
      const flaglessByGap = ["2026-08-09", "2026-08-03", "2026-08-02"].map((date) => ({
        rate: 0.16,
        date,
      }));
      const sameDay = { rate: 0.17, date: requestedDate };
      const unsupportedFinality = {
        rate: 0.18,
        date: "2026-08-09",
        provisional: false,
      };

      vi.setSystemTime(new Date("2026-08-09T12:00:00Z"));
      for (const entry of [...flaglessByGap, unsupportedFinality]) {
        expect(nextBudgetFxMaturityAt({ "BRL/EUR": { [requestedDate]: entry } })).toBe(maturity);
      }
      expect(nextBudgetFxMaturityAt({ "BRL/EUR": { [requestedDate]: sameDay } })).toBeNull();

      const olderPlanningQuote = {
        rate: 0.15,
        date: "2026-08-08",
        fetchedAt: "2026-08-08T12:00:00.000Z",
        provisional: true,
      };
      for (const merged of [
        mergeBudgetFxRatesByDate(
          { "BRL/EUR": { [requestedDate]: olderPlanningQuote } },
          { "BRL/EUR": { [requestedDate]: flaglessByGap[0] } }
        ),
        mergeBudgetFxRatesByDate(
          { "BRL/EUR": { [requestedDate]: flaglessByGap[0] } },
          { "BRL/EUR": { [requestedDate]: olderPlanningQuote } }
        ),
      ]) {
        expect(nextBudgetFxMaturityAt(merged)).toBe(maturity);
      }

      vi.setSystemTime(new Date("2026-08-10T12:00:00Z"));
      for (const entry of [...flaglessByGap, unsupportedFinality]) {
        expect(
          resolveBudgetFxRate(
            {},
            { "BRL/EUR": { [requestedDate]: entry } },
            "BRL",
            "EUR",
            requestedDate
          )
        ).toBeNull();
        expect(
          resolveBudgetFxRate(
            {},
            { "EUR/BRL": { [requestedDate]: entry } },
            "BRL",
            "EUR",
            requestedDate
          )
        ).toBeNull();
      }
      expect(
        resolveBudgetFxRate(
          {},
          { "BRL/EUR": { [requestedDate]: sameDay } },
          "BRL",
          "EUR",
          requestedDate
        )?.rate
      ).toBe(0.17);

      const cfg = budgetWithTransactions(
        [
          {
            id: "flagless-future-brl",
            date: requestedDate,
            amount: 100,
            currency: "BRL",
            tag: "Groceries",
            tagItemId: "groceries-item",
          },
        ],
        { fxRatesByDate: { "BRL/EUR": { [requestedDate]: flaglessByGap[0] } } }
      );
      expect(collectMissingBudgetFxRates(cfg)).toEqual([
        { pair: "BRL/EUR", from: "BRL", target: "EUR", date: requestedDate },
      ]);

      const acquiredAtMaturity = {
        rate: 0.19,
        date: "2026-08-07",
        fetchedAt: "2026-08-10T10:00:00.000Z",
      };
      expect(
        resolveBudgetFxRate(
          {},
          { "BRL/EUR": { [requestedDate]: acquiredAtMaturity } },
          "BRL",
          "EUR",
          requestedDate
        )?.rate
      ).toBe(0.19);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails provenance-free dated rates closed at maturity", () => {
    vi.useFakeTimers();
    try {
      const requestedDate = "2026-08-10";
      const maturity = Date.parse(`${requestedDate}T00:00:00Z`);
      const rateOnly = { rate: 0.16 };
      const provenancePoorEntries = [rateOnly, { ...rateOnly, provisional: true }];

      vi.setSystemTime(new Date("2026-08-09T12:00:00Z"));
      for (const entry of provenancePoorEntries) {
        expect(nextBudgetFxMaturityAt({ "BRL/EUR": { [requestedDate]: entry } })).toBe(maturity);
        expect(
          resolveBudgetFxRate(
            {},
            { "BRL/EUR": { [requestedDate]: entry } },
            "BRL",
            "EUR",
            requestedDate
          )?.rate
        ).toBe(0.16);
      }

      vi.setSystemTime(new Date("2026-08-10T12:00:00Z"));
      for (const entry of provenancePoorEntries) {
        expect(
          resolveBudgetFxRate(
            {},
            { "BRL/EUR": { [requestedDate]: entry } },
            "BRL",
            "EUR",
            requestedDate
          )
        ).toBeNull();
        expect(
          resolveBudgetFxRate(
            {},
            { "EUR/BRL": { [requestedDate]: entry } },
            "BRL",
            "EUR",
            requestedDate
          )
        ).toBeNull();
      }

      const cfg = budgetWithTransactions(
        [
          {
            id: "provenance-free-brl",
            date: requestedDate,
            amount: -100,
            currency: "BRL",
            tag: "Groceries",
            tagItemId: "groceries-item",
          },
        ],
        { fxRatesByDate: { "BRL/EUR": { [requestedDate]: rateOnly } } }
      );
      expect(collectBudgetFxIssues(cfg)).toHaveLength(1);
      expect(collectMissingBudgetFxRates(cfg)).toEqual([
        { pair: "BRL/EUR", from: "BRL", target: "EUR", date: requestedDate },
      ]);
      expect(
        computeMonthValues(
          cfg.years[2026].months[2],
          cfg.fxRates,
          cfg.baseCurrency,
          cfg.fxRatesByDate,
          cfg.years[2026]
        ).Groceries
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains zero foreign transactions without acquiring or gating dated FX", () => {
    for (const amount of [0, -0]) {
      const cfg = budgetWithTransactions([
        {
          id: `zero-brl-${String(amount)}`,
          date: "2026-08-10",
          amount,
          currency: "BRL",
          tag: "Groceries",
          tagItemId: "groceries-item",
        },
      ]);
      expect(collectBudgetFxIssues(cfg)).toEqual([]);
      expect(collectMissingBudgetFxRates(cfg)).toEqual([]);
    }

    const nonzero = budgetWithTransactions([
      {
        id: "nonzero-brl",
        date: "2026-08-10",
        amount: 1,
        currency: "BRL",
        tag: "Groceries",
        tagItemId: "groceries-item",
      },
    ]);
    expect(collectBudgetFxIssues(nonzero)).toHaveLength(1);
    expect(collectMissingBudgetFxRates(nonzero)).toHaveLength(1);
  });

  it("converges divergent dated quotes with the same write clock", () => {
    const left = {
      rate: 0.15,
      date: "2026-08-01",
      fetchedAt: "2026-08-01T12:00:00.000Z",
      updatedAt: "2026-08-01T12:00:00.000Z",
    };
    const right = { ...left, rate: 0.16 };
    expect(
      mergeBudgetFxRatesByDate(
        { "BRL/EUR": { "2026-08-01": left } },
        { "BRL/EUR": { "2026-08-01": right } }
      )
    ).toEqual(
      mergeBudgetFxRatesByDate(
        { "BRL/EUR": { "2026-08-01": right } },
        { "BRL/EUR": { "2026-08-01": left } }
      )
    );
  });
});
