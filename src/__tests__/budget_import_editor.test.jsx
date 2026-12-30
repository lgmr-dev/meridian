import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ImportTransactionEditor, {
  evaluateImportReview,
  importReviewDraft,
} from "../features/budget/ImportTransactionEditor";
import ImportReviewModal from "../features/budget/ImportReviewModal";
import { applyBudgetTransactionReview } from "../features/budget/importAdjustments";
import { makeImportFingerprint } from "../features/budget/importHash";
import { applyLang } from "../i18n";
import { legacySplitTransaction } from "../../tests/fixtures/budgetLegacySplit";

const source = {
  id: "bank-row",
  date: "2026-01-05",
  amount: -100,
  currency: "EUR",
  bank: "N26",
  payee: "Synthetic shop",
  description: "Original receipt",
  note: "",
  tag: null,
};

function Editor({ transaction = source, lang = "en" }) {
  const [entry, setEntry] = useState(null);
  return (
    <ImportTransactionEditor
      tx={transaction}
      entry={entry}
      lang={lang}
      onChange={setEntry}
      onUndo={() => setEntry(null)}
    />
  );
}

afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("Budget import review editor", () => {
  it("opening the editor and returning fields to baseline produces no authored patch", () => {
    const draft = importReviewDraft(source, "en");
    expect(evaluateImportReview(source, draft)).toMatchObject({
      patch: {},
      preview: source,
      error: null,
    });
    render(<Editor />);
    expect(screen.getByRole("button", { name: "Undo edits" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Transaction name" }), {
      target: { value: "Fuel" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo edits" }));
    expect(screen.getByRole("textbox", { name: "Transaction name" })).toHaveValue(source.payee);
    expect(screen.getByRole("button", { name: "Undo edits" })).toBeDisabled();
  });

  it.each([
    ["en", "-80.50"],
    ["pt-BR", "-80,50"],
  ])("authors a complete signed amount in %s", (lang, amount) => {
    const reviewed = evaluateImportReview(source, {
      ...importReviewDraft(source, lang),
      amount,
      payee: "Fuel",
      note: "Personal portion",
    });
    expect(reviewed).toMatchObject({
      patch: { amount: -80.5, payee: "Fuel", note: "Personal portion" },
      preview: { amount: -80.5, importSource: { amount: -100 } },
      error: null,
    });
  });

  it.each(["", "-", "12tail", "1e3", "NaN", "Infinity"])(
    "rejects incomplete or non-locale amount %s",
    (amount) => {
      expect(evaluateImportReview(source, { ...importReviewDraft(source, "en"), amount })).toEqual({
        error: "invalidAmount",
      });
    }
  );

  it("preserves a saved split amount on open/no-op and permits a direct manual override", () => {
    const shared = legacySplitTransaction(source);
    expect(evaluateImportReview(shared, importReviewDraft(shared, "en")).patch).toEqual({});
    expect(evaluateImportReview(shared, importReviewDraft(shared, "en")).preview).toBe(shared);
    expect(
      evaluateImportReview(shared, {
        ...importReviewDraft(shared, "en"),
        amount: "-70",
      })
    ).toMatchObject({
      patch: { amount: -70 },
      preview: { amount: -70, householdShare: null },
    });
  });

  it("offers only name, amount and note, with invalid-amount feedback", () => {
    render(<Editor />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getAllByRole("textbox")).toHaveLength(3);
    const amount = screen.getByRole("textbox", { name: "Budget amount (EUR)" });
    expect(amount).toBeEnabled();
    fireEvent.change(amount, {
      target: { value: "-" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid amount");
    expect(amount).toHaveAttribute("aria-invalid", "true");
  });

  it("keeps a previously split corrected amount editable without restoring its bank or split basis", () => {
    const adjusted = applyBudgetTransactionReview(source, { amount: -80 });
    const shared = legacySplitTransaction(adjusted, { amount: -48 });
    render(<Editor transaction={shared} />);
    const amount = screen.getByRole("textbox", { name: "Budget amount (EUR)" });
    expect(amount).toHaveValue("-48");
    expect(amount).toBeEnabled();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    fireEvent.change(amount, { target: { value: "-40" } });
    fireEvent.click(screen.getByRole("button", { name: "Undo edits" }));
    expect(amount).toHaveValue("-48");
  });

  it("does not turn untouched editor values into overrides after a peer changes the record", () => {
    const existing = { ...source, importFingerprint: makeImportFingerprint(source) };
    const parsed = { ...existing, id: "parsed-row" };
    const onApply = vi.fn(() => ({ applied: true }));
    const props = {
      open: true,
      onClose: vi.fn(),
      onApply,
      transactions: [parsed],
      existingTransactions: [existing],
    };
    const view = render(<ImportReviewModal {...props} currentTransactions={[existing]} />);
    fireEvent.change(
      screen.getByRole("combobox", { name: "Resolve duplicate match for Synthetic shop" }),
      { target: { value: "existing:bank-row" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit / note" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Transaction name" }), {
      target: { value: "Our" },
    });
    view.rerender(
      <ImportReviewModal
        {...props}
        currentTransactions={[{ ...existing, amount: -50, note: "Peer note" }]}
      />
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Transaction name" }), {
      target: { value: "Our groceries" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply 1 updates" }));
    expect(onApply.mock.calls[0][0][0].reviewPatch).toEqual({ payee: "Our groceries" });
  });

  it("reviews notes against a peer's current share and its matching intent register", () => {
    const existing = legacySplitTransaction(source, { updatedAt: "2026-01-06T10:00:00.000Z" });
    const current = legacySplitTransaction(source, {
      amount: -50,
      numerator: 1,
      denominator: 2,
      updatedAt: "2026-01-06T10:00:01.000Z",
    });
    const onApply = vi.fn(() => ({ applied: true }));
    render(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        onApply={onApply}
        transactions={[{ ...source, id: "parsed-row" }]}
        existingTransactions={[existing]}
        currentTransactions={[current]}
      />
    );
    fireEvent.change(
      screen.getByRole("combobox", { name: "Resolve duplicate match for Synthetic shop" }),
      { target: { value: "existing:bank-row" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit / note" }));
    expect(screen.getByRole("textbox", { name: "Budget amount (EUR)" })).toHaveValue("-50");
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
      target: { value: "Keep the peer's fraction" },
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply 1 updates" }));
    expect(onApply.mock.calls[0][0][0].reviewPatch).toEqual({ note: "Keep the peer's fraction" });
  });

  it("blocks a pending review after currency changes until the edits are explicitly undone", () => {
    const existing = { ...source, importFingerprint: makeImportFingerprint(source) };
    const parsed = { ...existing, id: "parsed-row" };
    const props = {
      open: true,
      onClose: vi.fn(),
      onApply: vi.fn(),
      transactions: [parsed],
      existingTransactions: [existing],
    };
    const view = render(<ImportReviewModal {...props} currentTransactions={[existing]} />);
    fireEvent.change(
      screen.getByRole("combobox", { name: "Resolve duplicate match for Synthetic shop" }),
      { target: { value: "existing:bank-row" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit / note" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Budget amount (EUR)" }), {
      target: { value: "-80" },
    });
    view.rerender(
      <ImportReviewModal {...props} currentTransactions={[{ ...existing, currency: "USD" }]} />
    );
    expect(screen.getByRole("button", { name: "Apply 1 updates" })).toBeDisabled();
    expect(screen.getByText(/currency changed/)).toHaveAttribute("role", "alert");
    expect(screen.getByRole("textbox", { name: "Budget amount (EUR)" })).toHaveValue("-80");
    fireEvent.click(screen.getByRole("button", { name: "Undo edits" }));
    expect(screen.getByRole("button", { name: "Apply 1 updates" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "Budget amount (USD)" })).toHaveValue("-100");
    expect(props.onApply).not.toHaveBeenCalled();
  });
});
