import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import BudgetMonthlyView, { applyImportSelection } from "../features/budget/BudgetMonthlyView";
import BudgetSidebar from "../features/budget/BudgetSidebar";
import ImportReviewModal from "../features/budget/ImportReviewModal";
import { applyLang } from "../i18n";
import {
  beginImportForHash,
  finishImportForHash,
  makeImportFingerprint,
  makeImportIdempotencyKey,
  makeImportMonthKey,
  matchImportedTransactionsDetailed,
} from "../features/budget/importHash";

vi.mock("../theme", () => ({
  C: {
    bg: "#111",
    panel: "#222",
    border: "#333",
    inputBg: "#000",
    text: "#fff",
    textDim: "#bbb",
    muted: "#888",
    accent: "#f0f",
    accent2: "#ff0",
    accent3: "#0ff",
    danger: "#f44",
    pine: "#0aa",
  },
  mono: {},
  sans: {},
}));

function monthlyConfig(yearData, appliedHashes = []) {
  return {
    cfg: {
      fxRates: { "BRL/EUR": 0.165 },
      availableTags: ["Groceries"],
      imports: { appliedHashes },
      years: { 2026: yearData },
    },
    addTransactions: vi.fn(),
    applyImportSelection: vi.fn(),
    updateTransaction: vi.fn(),
    removeTransaction: vi.fn(),
    clearMonth: vi.fn(),
    removeImportBatch: vi.fn(() => ({ removed: true })),
    updateManualEntry: vi.fn(),
  };
}

function monthlyYearData(monthImports = []) {
  return {
    type: "dynamic",
    groups: [],
    months: {
      5: { transactions: [], manualEntries: {}, imports: monthImports },
    },
  };
}

function tx(id, payee) {
  return {
    id,
    date: "2026-05-01",
    bank: "DKB",
    payee,
    description: "",
    amount: -10,
    currency: "EUR",
    tag: null,
    note: "",
  };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.removeItem("meridian:lang");
  applyLang("en");
});

function sidebarConfig(importJSON = vi.fn()) {
  return {
    cfg: { baseCurrency: "EUR", decimals: 0, availableTags: [] },
    exportJSON: vi.fn(),
    importJSON,
    reloadSavedConfigs: async ({ signal } = {}) => {
      const response = await fetch("/api/config/user-configs", { signal });
      return (await response.json()).configs;
    },
    upd: vi.fn(),
    addAvailableTag: vi.fn(),
    removeAvailableTag: vi.fn(),
    baseCurrencyLocked: false,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function jsonResponse(decimals) {
  return { json: async () => ({ configs: { "meridian:budget-catalog-preview": { decimals } } }) };
}

function installControlledFileReaders() {
  const readers = [];
  class ControlledFileReader {
    readAsText(file) {
      this.file = file;
      readers.push(this);
    }

    abort() {
      this.aborted = true;
    }
  }
  vi.stubGlobal("FileReader", ControlledFileReader);
  return readers;
}

describe("Budget import review UX", () => {
  it("accepts every schema-valid three-letter Budget currency without persisting partial input", () => {
    const upd = vi.fn();
    render(
      <BudgetSidebar
        config={{
          cfg: { baseCurrency: "EUR", decimals: 0, availableTags: [] },
          exportJSON: vi.fn(),
          importJSON: vi.fn(),
          upd,
          addAvailableTag: vi.fn(),
          removeAvailableTag: vi.fn(),
          baseCurrencyLocked: false,
        }}
      />
    );

    const currency = screen.getByRole("combobox", { name: "Budget base currency" });
    fireEvent.change(currency, { target: { value: "j" } });
    expect(upd).not.toHaveBeenCalled();
    fireEvent.change(currency, { target: { value: "jpy" } });
    fireEvent.blur(currency);
    expect(upd).toHaveBeenCalledWith("baseCurrency", "JPY");
  });

  it("cancels a focused base-currency draft on Escape without authoring a change", () => {
    const upd = vi.fn();
    render(
      <BudgetSidebar
        config={{
          cfg: { baseCurrency: "EUR", decimals: 0, availableTags: [] },
          upd,
          baseCurrencyLocked: false,
        }}
      />
    );
    const currency = screen.getByRole("combobox", { name: "Budget base currency" });
    currency.focus();
    fireEvent.change(currency, { target: { value: "USD" } });
    fireEvent.keyDown(currency, { key: "Escape" });
    expect(upd).not.toHaveBeenCalled();
    expect(currency).toHaveValue("EUR");
    currency.focus();
    fireEvent.change(currency, { target: { value: "BRL" } });
    fireEvent.keyDown(currency, { key: "Enter" });
    expect(upd).toHaveBeenCalledExactlyOnceWith("baseCurrency", "BRL");
  });

  it("announces a JSON file read failure without attempting an import", () => {
    class FailingFileReader {
      readAsText() {
        this.onerror?.();
      }
    }
    vi.stubGlobal("FileReader", FailingFileReader);
    const importJSON = vi.fn();
    const { container } = render(
      <BudgetSidebar
        config={{
          cfg: { baseCurrency: "EUR", decimals: 0, availableTags: [] },
          exportJSON: vi.fn(),
          importJSON,
          upd: vi.fn(),
          addAvailableTag: vi.fn(),
          removeAvailableTag: vi.fn(),
          baseCurrencyLocked: false,
        }}
      />
    );

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: {
        files: [new globalThis.File(["{"], "broken.json", { type: "application/json" })],
      },
    });

    expect(screen.getByRole("alert")).toHaveTextContent("Invalid JSON format");
    expect(importJSON).not.toHaveBeenCalled();
  });

  it("announces a parseable JSON root rejected by Budget validation", () => {
    const readers = installControlledFileReaders();
    const importJSON = vi.fn(() => false);
    const { container } = render(<BudgetSidebar config={sidebarConfig(importJSON)} />);

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File(["null"], "invalid-root.json")] },
    });
    act(() => readers[0].onload({ target: { result: "null" } }));

    expect(importJSON).toHaveBeenCalledWith("null", { mergeDirty: true });
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid JSON format");
  });

  it("ignores an older JSON file completion after a newer file selection", () => {
    const readers = installControlledFileReaders();
    const importJSON = vi.fn(() => true);
    const { container } = render(<BudgetSidebar config={sidebarConfig(importJSON)} />);
    const input = container.querySelector('input[type="file"]');

    fireEvent.change(input, {
      target: { files: [new globalThis.File(["first"], "first.json")] },
    });
    fireEvent.change(input, {
      target: { files: [new globalThis.File(["second"], "second.json")] },
    });
    act(() => readers[1].onload({ target: { result: "second" } }));
    act(() => readers[0].onload({ target: { result: "first" } }));

    expect(importJSON).toHaveBeenCalledTimes(1);
    expect(importJSON).toHaveBeenCalledWith("second", { mergeDirty: true });
  });

  it("ignores an older server reload completion after a newer reload", async () => {
    const first = deferred();
    const second = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    );
    const importJSON = vi.fn(() => true);
    render(<BudgetSidebar config={sidebarConfig(importJSON)} />);
    const reload = screen.getByRole("button", { name: /Reload from server/ });

    fireEvent.click(reload);
    fireEvent.click(reload);
    second.resolve(jsonResponse(2));
    await waitFor(() => expect(importJSON).toHaveBeenCalledTimes(1));
    first.resolve(jsonResponse(1));
    await act(async () => {});

    expect(importJSON).toHaveBeenCalledTimes(1);
    expect(JSON.parse(importJSON.mock.calls[0][0]).decimals).toBe(2);
  });

  it("shares latest-intent fencing from a JSON file to a server reload", async () => {
    const readers = installControlledFileReaders();
    const reloadResult = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => reloadResult.promise)
    );
    const importJSON = vi.fn(() => true);
    const { container } = render(<BudgetSidebar config={sidebarConfig(importJSON)} />);

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File(["file"], "file.json")] },
    });
    fireEvent.click(screen.getByRole("button", { name: /Reload from server/ }));
    reloadResult.resolve(jsonResponse(2));
    await waitFor(() => expect(importJSON).toHaveBeenCalledTimes(1));
    act(() => readers[0].onload({ target: { result: "file" } }));

    expect(importJSON).toHaveBeenCalledTimes(1);
    expect(JSON.parse(importJSON.mock.calls[0][0]).decimals).toBe(2);
  });

  it("shares latest-intent fencing from a server reload to a JSON file", async () => {
    const readers = installControlledFileReaders();
    const reloadResult = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => reloadResult.promise)
    );
    const importJSON = vi.fn(() => true);
    const { container } = render(<BudgetSidebar config={sidebarConfig(importJSON)} />);

    fireEvent.click(screen.getByRole("button", { name: /Reload from server/ }));
    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File(["file"], "file.json")] },
    });
    act(() => readers[0].onload({ target: { result: "file" } }));
    reloadResult.resolve(jsonResponse(1));
    await act(async () => {});

    expect(importJSON).toHaveBeenCalledTimes(1);
    expect(importJSON).toHaveBeenCalledWith("file", { mergeDirty: true });
  });

  it("shows import additions and reviewed updates before disclosing removal consequences", () => {
    const yearData = monthlyYearData([
      {
        id: "batch-1",
        fileName: "jan.csv",
        bank: "DKB",
        importedAt: "2026-05-02T10:00:00.000Z",
        addedCount: 2,
        updatedExistingCount: 1,
      },
      {
        id: "batch-2",
        fileName: "feb.csv",
        bank: "DKB",
        importedAt: "2026-05-03T10:00:00.000Z",
        addedCount: 1,
        updatedExistingCount: 0,
      },
    ]);
    render(
      <BudgetMonthlyView
        config={monthlyConfig(yearData)}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^IMPORTS \(2\)/ }));
    expect(screen.getByText("2 added · 1 updated")).toBeInTheDocument();
    const removeButtons = [
      screen.getByRole("button", { name: "Remove import batch jan.csv" }),
      screen.getByRole("button", { name: "Remove import batch feb.csv" }),
    ];

    fireEvent.click(removeButtons[0]);
    expect(
      screen.getByText("Remove imported additions? Reviewed edits to existing transactions remain.")
    ).toBeInTheDocument();
  });

  it("moves focus into import-removal confirmation and restores it on Escape", () => {
    const yearData = monthlyYearData([
      {
        id: "batch-1",
        fileName: "jan.csv",
        bank: "DKB",
        importedAt: "2026-05-02T10:00:00.000Z",
        addedCount: 2,
        updatedExistingCount: 1,
      },
    ]);
    const config = monthlyConfig(yearData);
    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^IMPORTS \(1\)/ }));
    const trigger = screen.getByRole("button", { name: "Remove import batch jan.csv" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "No" })).toHaveFocus();

    fireEvent.keyDown(
      screen.getByText(
        "Remove imported additions? Reviewed edits to existing transactions remain."
      ),
      { key: "Escape" }
    );
    expect(screen.getByRole("button", { name: "Remove import batch jan.csv" })).toHaveFocus();
    expect(config.removeImportBatch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove import batch jan.csv" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(config.removeImportBatch).toHaveBeenCalledWith(2026, 5, "batch-1", {
      expectedYearIncarnation: expect.any(String),
    });
    expect(screen.getByRole("button", { name: /^IMPORTS \(1\)/ })).toHaveFocus();
  });

  it("sorts tag dropdowns and excludes removed rows from apply", () => {
    const onApply = vi.fn();
    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[tx("keep", "KEEP"), tx("drop", "DROP")]}
        suggestions={new Map()}
        availableTags={["zulu", "alpha", "Beta"]}
        onApply={onApply}
      />
    );

    expect(screen.getByText("Importing 2 transactions")).toBeInTheDocument();
    expect(screen.getAllByText("5/1/2026")).toHaveLength(2);

    const keepSelect = screen.getByLabelText("Tag for KEEP");
    expect(
      [...within(keepSelect).getAllByRole("option")].map((option) => option.textContent)
    ).toEqual(["pick…", "alpha", "Beta", "zulu"]);

    fireEvent.click(screen.getByRole("button", { name: "Remove imported row for DROP" }));

    expect(screen.queryByText("DROP")).not.toBeInTheDocument();
    expect(screen.getByText("Importing 1 transactions")).toBeInTheDocument();

    fireEvent.change(keepSelect, { target: { value: "alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply 1 additions" }));

    expect(onApply).toHaveBeenCalledWith([{ txId: "keep", tag: "alpha" }], [0]);
    expect(
      applyImportSelection(
        [tx("keep", "KEEP"), tx("drop", "DROP")],
        [{ txId: "keep", tag: "alpha" }],
        [0]
      )
    ).toEqual([
      expect.objectContaining({
        id: "keep",
        payee: "KEEP",
        tag: "alpha",
      }),
    ]);
  });

  it("splits re-import rows into already-in-budget and new-row sections", () => {
    const existing = tx("existing", "KEEP");
    existing.importFingerprint = makeImportFingerprint(existing);
    const matched = tx("matched", "KEEP");
    matched.importFingerprint = existing.importFingerprint;
    const added = tx("added", "NEW SHOP");
    added.importFingerprint = makeImportFingerprint(added);

    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[matched, added]}
        existingTransactions={[existing]}
        suggestions={new Map()}
        availableTags={["alpha", "Beta"]}
        onApply={vi.fn()}
      />
    );

    expect(
      screen.getByText("Already in budget — pick tags for rows you missed")
    ).toBeInTheDocument();
    expect(screen.getByText("New rows")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Apply 1 updates + 1 additions" })
    ).toBeInTheDocument();
  });

  it("carries the reviewed tag's stable item identity into apply", () => {
    const onApply = vi.fn();
    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[tx("stable-tag", "BOOK SHOP")]}
        suggestions={new Map()}
        availableTags={["Books"]}
        availableTagItemIds={{ Books: "item-books" }}
        onApply={onApply}
      />
    );

    fireEvent.change(screen.getByLabelText("Tag for BOOK SHOP"), {
      target: { value: "Books" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply 1 additions" }));

    expect(onApply).toHaveBeenCalledWith(
      [{ txId: "stable-tag", tag: "Books", tagItemId: "item-books" }],
      [0]
    );
  });

  it("requires an explicit identity choice for an exact fingerprint collision", () => {
    const existing = tx("existing", "COFFEE SHOP");
    existing.description = "Card payment";
    existing.importFingerprint = makeImportFingerprint(existing);
    const later = tx("later", "COFFEE SHOP");
    later.description = "Card payment";
    later.importFingerprint = existing.importFingerprint;
    const onApply = vi.fn();

    expect(matchImportedTransactionsDetailed([later], [existing])).toEqual([
      { match: existing, candidates: [existing], ambiguous: true },
    ]);

    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[later]}
        existingTransactions={[existing]}
        suggestions={new Map()}
        availableTags={["Dining"]}
        onApply={onApply}
      />
    );

    const apply = screen.getByRole("button", { name: "Apply 1 updates" });
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByRole("combobox", { name: /Resolve duplicate match/ }), {
      target: { value: "new" },
    });
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith([{ txId: "later", tag: null, matchAction: "new" }], [0]);
  });

  it("switches tag authority to a selected existing row's actual year", () => {
    const existing = tx("existing", "COFFEE SHOP");
    existing.importFingerprint = makeImportFingerprint(existing);
    existing.__budgetPeriod = "2027-02";
    existing.__budgetAvailableTags = ["2027 live item"];
    const repeated = tx("repeated", "COFFEE SHOP");
    repeated.importFingerprint = existing.importFingerprint;

    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[repeated]}
        existingTransactions={[existing]}
        suggestions={new Map([["repeated", { tag: "2026 live item", confidence: 0.9 }]])}
        availableTags={["2026 live item"]}
        onApply={vi.fn()}
      />
    );

    const identity = screen.getByRole("combobox", {
      name: "Resolve duplicate match for COFFEE SHOP",
    });
    expect(within(identity).getByRole("option", { name: /2027-02/ })).toBeInTheDocument();
    fireEvent.change(identity, { target: { value: "existing:existing" } });
    const tagSelect = screen.getByLabelText("Tag for COFFEE SHOP");
    expect(
      [...within(tagSelect).getAllByRole("option")].map((option) => option.textContent)
    ).toEqual(["pick…", "2027 live item"]);
    expect(tagSelect).toHaveValue("");
  });

  it("allocates a shared fingerprint candidate to the correct later parsed row", () => {
    const existing = tx("existing", "COFFEE SHOP");
    existing.description = "prior statement row";
    existing.importFingerprint = makeImportFingerprint(existing);
    const first = tx("first", "COFFEE SHOP");
    first.description = "new same-day charge";
    first.importFingerprint = existing.importFingerprint;
    const second = tx("second", "COFFEE SHOP");
    second.description = "prior statement row";
    second.importFingerprint = existing.importFingerprint;
    const details = matchImportedTransactionsDetailed([first, second], [existing]);
    expect(details.map((detail) => detail.candidates.map((candidate) => candidate.id))).toEqual([
      ["existing"],
      ["existing"],
    ]);
    const onApply = vi.fn();

    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[first, second]}
        existingTransactions={[existing]}
        suggestions={new Map()}
        availableTags={["Dining"]}
        onApply={onApply}
      />
    );

    const identity = screen.getAllByLabelText(/Resolve duplicate match for COFFEE SHOP/);
    fireEvent.change(identity[0], { target: { value: "new" } });
    fireEvent.change(identity[1], { target: { value: "existing:existing" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 updates \+ 1 additions/ }));

    expect(onApply).toHaveBeenCalledWith(
      [
        { txId: "first", tag: null, matchAction: "new" },
        {
          txId: "second",
          tag: null,
          tagAction: "keep",
          matchAction: "existing:existing",
        },
      ],
      [0, 1]
    );
  });

  it("supports a complete one-to-one assignment across two parsed and two existing collisions", () => {
    const firstExisting = tx("existing-a", "COFFEE SHOP");
    firstExisting.description = "morning receipt";
    firstExisting.tag = "Breakfast";
    firstExisting.importFingerprint = makeImportFingerprint(firstExisting);
    const secondExisting = tx("existing-b", "COFFEE SHOP");
    secondExisting.description = "afternoon receipt";
    secondExisting.tag = "Snack";
    secondExisting.importFingerprint = firstExisting.importFingerprint;
    const firstParsed = tx("parsed-a", "COFFEE SHOP");
    firstParsed.importFingerprint = firstExisting.importFingerprint;
    const secondParsed = tx("parsed-b", "COFFEE SHOP");
    secondParsed.importFingerprint = firstExisting.importFingerprint;
    const onApply = vi.fn();

    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[firstParsed, secondParsed]}
        existingTransactions={[firstExisting, secondExisting]}
        suggestions={new Map()}
        availableTags={["Breakfast", "Snack"]}
        onApply={onApply}
      />
    );

    const identity = screen.getAllByLabelText(/Resolve duplicate match for COFFEE SHOP/);
    fireEvent.change(identity[0], { target: { value: "existing:existing-b" } });
    expect(identity[1].querySelector('option[value="existing:existing-b"]')).toBeDisabled();
    fireEvent.change(identity[1], { target: { value: "existing:existing-a" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply 2 updates/i }));

    expect(onApply).toHaveBeenCalledWith(
      [
        {
          txId: "parsed-a",
          tag: "Snack",
          tagAction: "keep",
          matchAction: "existing:existing-b",
        },
        {
          txId: "parsed-b",
          tag: "Breakfast",
          tagAction: "keep",
          matchAction: "existing:existing-a",
        },
      ],
      [0, 1]
    );
  });

  it("never offers a global preference tag without a live item in the selected year", async () => {
    const yearData = monthlyYearData([]);
    yearData.months[5].transactions = [
      { ...tx("manual", "MANUAL ROW"), tag: null, tagItemId: null },
    ];
    const config = monthlyConfig(yearData);
    const csv =
      "Booking Date,Partner Name,Payment Reference,Amount (EUR)\n" + "2026-05-01,Shop,Card,-10\n";
    const { container } = render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    const manualTagSelect = screen
      .getAllByRole("combobox")
      .find((select) => select.querySelector('option[value=""]')?.textContent === "— select tag —");
    expect(manualTagSelect).toBeDefined();
    expect(within(manualTagSelect).queryByRole("option", { name: "Groceries" })).toBeNull();

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File([csv], "synthetic-export.csv", { type: "text/csv" })] },
    });
    const importTagSelect = await screen.findByLabelText("Tag for Shop");
    expect(
      [...within(importTagSelect).getAllByRole("option")].map((option) => option.textContent)
    ).toEqual(["pick…"]);
    fireEvent.click(screen.getByRole("button", { name: "Close import review" }));
  });

  it("cancels an open CSV review when the target year is remotely recreated", async () => {
    const oldYear = monthlyYearData([]);
    oldYear.incarnationId = "incarnation-old";
    oldYear.incarnationCreatedAt = "2026-08-30T10:00:00.000Z";
    oldYear.groups = [
      {
        id: "group-old",
        name: "Expenses",
        type: "expense",
        updatedAt: oldYear.incarnationCreatedAt,
        categories: [
          {
            id: "category-old",
            name: "Food",
            updatedAt: oldYear.incarnationCreatedAt,
            items: [
              {
                id: "item-old",
                name: "Groceries",
                updatedAt: oldYear.incarnationCreatedAt,
              },
            ],
          },
        ],
      },
    ];
    const config = monthlyConfig(oldYear);
    const props = {
      config,
      year: 2026,
      selectedMonth: 5,
      setSelectedMonth: vi.fn(),
    };
    const csv =
      "Booking Date,Partner Name,Payment Reference,Amount (EUR)\n" + "2026-05-01,Shop,Card,-10\n";
    const rendered = render(<BudgetMonthlyView {...props} yearData={oldYear} />);
    fireEvent.change(rendered.container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File([csv], "synthetic-export.csv", { type: "text/csv" })] },
    });
    expect(
      await screen.findByRole("dialog", { name: "Review imported transactions" })
    ).toBeVisible();

    const replacement = {
      ...oldYear,
      incarnationId: "incarnation-new",
      incarnationCreatedAt: "2026-08-30T11:00:00.000Z",
      groups: [
        {
          ...oldYear.groups[0],
          id: "group-new",
          updatedAt: "2026-08-30T11:00:00.000Z",
          categories: [
            {
              ...oldYear.groups[0].categories[0],
              id: "category-new",
              updatedAt: "2026-08-30T11:00:00.000Z",
              items: [
                {
                  id: "item-new",
                  name: "Groceries",
                  updatedAt: "2026-08-30T11:00:00.000Z",
                },
              ],
            },
          ],
        },
      ],
    };
    config.cfg = { ...config.cfg, years: { 2026: replacement } };
    rendered.rerender(<BudgetMonthlyView {...props} yearData={replacement} />);

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Review imported transactions" })
      ).not.toBeInTheDocument();
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "A pending Budget action was canceled because its target changed elsewhere."
    );
    expect(config.applyImportSelection).not.toHaveBeenCalled();
  });

  it("renders a stale same-label item identity as uncategorized until explicitly rebound", () => {
    const yearData = monthlyYearData([]);
    yearData.groups = [
      {
        id: "group-expense",
        name: "Expense",
        type: "expense",
        categories: [
          {
            id: "category-home",
            name: "Home",
            items: [{ id: "item-new", name: "Groceries" }],
          },
        ],
      },
    ];
    yearData.months[5].transactions = [
      { ...tx("stale", "STALE ROW"), tag: "Groceries", tagItemId: "item-deleted" },
    ];
    render(
      <BudgetMonthlyView
        config={monthlyConfig(yearData)}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    const tagSelect = screen
      .getAllByRole("combobox")
      .find((select) => select.querySelector('option[value="Groceries"]'));
    expect(tagSelect).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent(/1 transactions untagged/);
  });

  it("does not synthesize a duplicate banner from stale applied hashes", async () => {
    const csv =
      "Booking Date,Partner Name,Payment Reference,Amount (EUR)\n" + "2026-05-01,Shop,Card,-10\n";
    const bytes = new globalThis.TextEncoder().encode(csv);
    const contentHash = await makeImportIdempotencyKey(bytes);
    const importHash = makeImportMonthKey(contentHash, 2026, 5);
    const yearData = monthlyYearData([]);

    const { container } = render(
      <BudgetMonthlyView
        config={monthlyConfig(yearData, [importHash])}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: {
        files: [new globalThis.File([csv], "synthetic-export (3).csv", { type: "text/csv" })],
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Importing 1 transactions")).toBeInTheDocument();
    });
    expect(screen.queryByText(/This file was already imported/)).not.toBeInTheDocument();
  });

  it("shows a non-blocking duplicate-batch banner", () => {
    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={[tx("new", "NEW SHOP")]}
        suggestions={new Map()}
        availableTags={["alpha"]}
        duplicateBatch={{
          importedAt: "2026-05-29T10:00:00.000Z",
          fileName: "jan.csv",
          txCount: 3,
        }}
        onApply={vi.fn()}
      />
    );

    expect(
      screen.getByText(/This file was already imported on .* as jan\.csv \(3 tx\)/)
    ).toBeInTheDocument();
  });

  it("refuses to rebucket a statement when no row matches the selected period", async () => {
    const yearData = monthlyYearData([]);
    const config = monthlyConfig(yearData);
    const csv = [
      "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
      "2026-04-05,Shop,April purchase,-10",
    ].join("\n");
    const { container } = render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File([csv], "april.csv", { type: "text/csv" })] },
    });

    expect(await screen.findByText(/No rows match May 2026/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(config.applyImportSelection).not.toHaveBeenCalled();
  });

  it("shows C6 import warnings in review and keeps the post-apply warning on its own timer", async () => {
    const yearData = monthlyYearData([]);
    const config = monthlyConfig(yearData);
    config.applyImportSelection.mockReturnValue({
      applied: true,
      txCount: 1,
      updatedExistingCount: 0,
    });
    const csv = [
      "\uFEFFEXTRATO DE CONTA SINTETICA C6 BANK",
      "Data Lançamento,Data Contábil,Título,Descrição,Entrada(R$),Saída(R$),Saldo do Dia(R$)",
      "02/05/2026,02/05/2026,Pix recebido,CLIENTE A,100.00,0.00,100.00",
      "03/05/2026,03/05/2026,Bad row,Bad amount,oops,0.00,100.00",
      "04/05/2026,04/05/2026,Ambiguous row,Both directions,100.00,75.00,125.00",
    ].join("\n");

    const { container } = render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File([csv], "c6.csv", { type: "text/csv" })] },
    });

    await screen.findByText("Importing 1 transactions");
    expect(screen.getByText("Import warnings")).toBeInTheDocument();
    expect(screen.getByText(/C6 row 4: invalid amount/)).toBeInTheDocument();
    expect(screen.getByText(/C6 row 5: both inflow and outflow are nonzero/)).toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Apply 1 additions" }));

    expect(config.applyImportSelection).toHaveBeenCalledTimes(1);
    expect(config.applyImportSelection.mock.calls[0][2]).toHaveLength(1);

    expect(screen.getByText(/C6: 1 additions/)).toBeInTheDocument();
    expect(screen.getByText(/C6 row 4: invalid amount/)).toBeInTheDocument();
    expect(screen.getByText(/C6 row 5: both inflow and outflow are nonzero/)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText(/C6 row 4: invalid amount/)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText(/C6: 1 additions/)).not.toBeInTheDocument();
  });

  it("releases import ownership when review unmounts so the same file can retry immediately", async () => {
    const yearData = monthlyYearData([]);
    const config = monthlyConfig(yearData);
    const csv = [
      "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
      "2026-05-05,Shop,Purchase,-10",
    ].join("\n");
    const bytes = new globalThis.TextEncoder().encode(csv);
    const contentHash = await makeImportIdempotencyKey(bytes);
    const view = render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData}
        selectedMonth={5}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.change(view.container.querySelector('input[type="file"]'), {
      target: { files: [new globalThis.File([csv], "n26.csv", { type: "text/csv" })] },
    });
    await screen.findByRole("dialog");
    view.unmount();

    expect(beginImportForHash(contentHash)).toBe(true);
    finishImportForHash(contentHash);
  });
});
