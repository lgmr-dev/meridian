import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { buildTagIndex, suggestTag } from "../features/budget/autoTag";
import ImportReviewModal from "../features/budget/ImportReviewModal";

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
  },
  mono: {},
  sans: {},
}));

function tx(id, payee, patch = {}) {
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
    ...patch,
  };
}

function suggestion(tag, confidence, alternatives = []) {
  return {
    tag,
    confidence,
    count: 5,
    totalSeen: 6,
    alternatives,
  };
}

function renderModal(props = {}) {
  return render(
    <ImportReviewModal
      open
      onClose={vi.fn()}
      transactions={[tx("c", "NORDMARKT")]}
      suggestions={new Map([["c", suggestion("Mercado", 0.9)]])}
      availableTags={["Mercado", "Restaurant", "Transport"]}
      onApply={vi.fn()}
      {...props}
    />
  );
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Budget ImportReviewModal", () => {
  it("renders action-oriented sections based on suggestion confidence", () => {
    renderModal({
      transactions: [tx("c", "NORDMARKT"), tx("a", "REWE"), tx("n", "INDIGO")],
      suggestions: new Map([
        ["c", suggestion("Mercado", 0.9)],
        ["a", suggestion("Mercado", 0.7, [{ tag: "Restaurant", count: 2 }])],
      ]),
    });

    expect(
      screen.getByRole("dialog", { name: /Review imported transactions/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/Ready to apply.*\(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Needs review.*\(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/No category suggested.*\(1\)/)).toBeInTheDocument();
  });

  it("accepts all confident suggestions", () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    renderModal({
      transactions: [tx("c1", "NORDMARKT"), tx("c2", "EDEKA"), tx("n", "INDIGO")],
      suggestions: new Map([
        ["c1", suggestion("Mercado", 0.9)],
        ["c2", suggestion("Mercado", 0.85)],
      ]),
      onApply,
      onClose,
    });

    fireEvent.click(screen.getByRole("button", { name: /Accept all/i }));

    expect(onApply).toHaveBeenCalledWith(
      [
        { txId: "c1", tag: "Mercado" },
        { txId: "c2", tag: "Mercado" },
        { txId: "n", tag: null },
      ],
      [0, 1, 2]
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps an explicitly cleared suggestion blank in both the review and apply payload", () => {
    const onApply = vi.fn();
    renderModal({
      transactions: [tx("clear", "REWE")],
      suggestions: new Map([["clear", suggestion("Mercado", 0.9)]]),
      onApply,
    });

    const tag = screen.getByLabelText("Tag for REWE");
    fireEvent.change(tag, { target: { value: "" } });
    expect(tag).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 additions/i }));

    expect(onApply).toHaveBeenCalledWith([{ txId: "clear", tag: null }], [0]);
  });

  it("preserves explicit review choices across unrelated transaction refreshes", () => {
    const onApply = vi.fn();
    const imported = [tx("refresh", "REWE")];
    const suggestions = new Map([["refresh", suggestion("Mercado", 0.9)]]);
    const view = renderModal({ transactions: imported, suggestions, onApply });

    fireEvent.change(screen.getByLabelText("Tag for REWE"), {
      target: { value: "Transport" },
    });
    view.rerender(
      <ImportReviewModal
        open
        onClose={vi.fn()}
        transactions={imported}
        suggestions={suggestions}
        availableTags={["Mercado", "Restaurant", "Transport"]}
        existingTransactions={[tx("unrelated", "OTHER")]}
        onApply={onApply}
      />
    );

    expect(screen.getByLabelText("Tag for REWE")).toHaveValue("Transport");
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 additions/i }));
    expect(onApply).toHaveBeenCalledWith([{ txId: "refresh", tag: "Transport" }], [0]);
  });

  it("keeps a rejected apply open with an actionable alert", () => {
    const onApply = vi.fn(() => ({ applied: false, reason: "invalid_tag_target" }));
    const onClose = vi.fn();
    renderModal({ onApply, onClose });

    fireEvent.click(screen.getByRole("button", { name: /Apply 1 additions/i }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/selected category changed/i);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not replace a manual tag choice when Accept all is used", () => {
    const onApply = vi.fn();
    renderModal({
      transactions: [tx("manual", "REWE")],
      suggestions: new Map([["manual", suggestion("Mercado", 0.9)]]),
      onApply,
    });

    fireEvent.change(screen.getByLabelText("Tag for REWE"), {
      target: { value: "Restaurant" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Accept all/i }));

    expect(onApply).toHaveBeenCalledWith([{ txId: "manual", tag: "Restaurant" }], [0]);
  });

  it("makes keep-existing an explicit displayed and applied tag decision", () => {
    const onApply = vi.fn();
    renderModal({
      transactions: [tx("parsed", "Cafe")],
      existingTransactions: [tx("existing", "Cafe", { tag: "Restaurant" })],
      suggestions: new Map(),
      onApply,
    });

    fireEvent.change(screen.getByLabelText(/Resolve duplicate match for Cafe/), {
      target: { value: "existing:existing" },
    });
    expect(screen.getByLabelText("Tag for Cafe")).toHaveValue("Restaurant");
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 update/i }));

    expect(onApply).toHaveBeenCalledWith(
      [
        {
          txId: "parsed",
          tag: "Restaurant",
          tagAction: "keep",
          matchAction: "existing:existing",
        },
      ],
      [0]
    );
  });

  it("bottom apply delegates closing to the owner after applying resolved rows", () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    renderModal({
      transactions: [tx("c", "NORDMARKT"), tx("n", "INDIGO")],
      suggestions: new Map([["c", suggestion("Mercado", 0.9)]]),
      availableTags: ["Mercado", "Transport"],
      onApply,
      onClose,
    });

    fireEvent.change(screen.getByLabelText("Tag for INDIGO"), { target: { value: "Transport" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply 2 additions/i }));

    expect(onApply).toHaveBeenCalledWith(
      [
        { txId: "c", tag: "Mercado" },
        { txId: "n", tag: "Transport" },
      ],
      [0, 1]
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows synthetic NORDMARKT history in the confident section", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 4, 17));
    const history = {
      years: {
        2026: {
          type: "dynamic",
          months: {
            1: {
              transactions: Array.from({ length: 5 }, (_, idx) =>
                tx(`h${idx}`, "NORDMARKT", { tag: "Mercado" })
              ),
              manualEntries: {},
            },
          },
        },
      },
    };
    const index = buildTagIndex(history);
    const imported = tx("new", "NORDMARKT");
    const found = suggestTag(index, imported, ["Mercado"]);

    renderModal({
      transactions: [imported],
      suggestions: new Map([["new", found]]),
      availableTags: ["Mercado"],
    });

    expect(screen.getByText(/Ready to apply.*\(1\)/)).toBeInTheDocument();
    expect(screen.getByText("NORDMARKT")).toBeInTheDocument();
    expect(screen.getByLabelText("Tag for NORDMARKT")).toHaveValue("Mercado");
  });

  it("shows suppressed rows with a blank category while keeping adjacent suggestions", () => {
    renderModal({
      transactions: [tx("skip", "TRANSFERENCIA"), tx("normal", "NORDMARKT")],
      suggestions: new Map([["normal", suggestion("Mercado", 0.9)]]),
      ruleMatches: new Map([
        [
          "skip",
          {
            action: "suppress_auto_tag",
            match: {
              bank: "DKB",
              merchant: "TRANSFERENCIA",
              currency: "EUR",
              direction: "expense",
            },
          },
        ],
      ]),
    });

    expect(screen.getByText("TRANSFERENCIA")).toBeInTheDocument();
    expect(screen.getByText(/No suggestion: previously skipped/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Tag for TRANSFERENCIA")).toHaveValue("");
    expect(screen.getByLabelText("Tag for NORDMARKT")).toHaveValue("Mercado");
  });

  it.each(["keep", "clear", "set"])(
    "displays the retained tag after explicitly matching a suppressed row, then applies %s",
    (decision) => {
      const onApply = vi.fn();
      renderModal({
        transactions: [tx("skip", "Cafe")],
        suggestions: new Map(),
        existingTransactions: [tx("existing", "Cafe", { tag: "Restaurant" })],
        ruleMatches: new Map([["skip", { action: "suppress_auto_tag" }]]),
        onApply,
      });
      const picker = () => screen.getByLabelText("Tag for Cafe");
      const identity = () => screen.getByLabelText(/Resolve duplicate match for Cafe/);
      expect(picker()).toHaveValue("");
      fireEvent.change(identity(), { target: { value: "existing:existing" } });
      expect(picker()).toHaveValue("Restaurant");
      fireEvent.change(identity(), { target: { value: "new" } });
      expect(picker()).toHaveValue("");
      fireEvent.change(identity(), { target: { value: "existing:existing" } });
      expect(picker()).toHaveValue("Restaurant");
      if (decision !== "keep")
        fireEvent.change(picker(), { target: { value: decision === "clear" ? "" : "Mercado" } });
      fireEvent.click(screen.getByRole("button", { name: /Apply 1 update/i }));
      expect(onApply).toHaveBeenCalledWith(
        [
          {
            txId: "skip",
            tag: decision === "keep" ? "Restaurant" : decision === "clear" ? null : "Mercado",
            ...(decision === "keep" ? { tagAction: "keep" } : {}),
            matchAction: "existing:existing",
          },
        ],
        [0]
      );
    }
  );

  it.each(["keep", "clear", "set"])(
    "represents an unavailable retained category without offering it as a new target: %s",
    (decision) => {
      const onApply = vi.fn();
      renderModal({
        transactions: [tx("skip", "Cafe")],
        suggestions: new Map(),
        existingTransactions: [
          tx("existing", "Cafe", {
            tag: "Retired category",
            tagItemId: "retired-item",
            __budgetAvailableTags: ["Restaurant"],
            __budgetTagItemIds: { Restaurant: "live-restaurant" },
          }),
        ],
        ruleMatches: new Map([["skip", { action: "suppress_auto_tag" }]]),
        onApply,
      });
      fireEvent.change(screen.getByLabelText(/Resolve duplicate match for Cafe/), {
        target: { value: "existing:existing" },
      });
      const picker = screen.getByLabelText("Tag for Cafe");
      expect(picker).toHaveValue("Retired category");
      expect(
        within(picker).getByRole("option", { name: "Retired category (unavailable)" })
      ).toBeDisabled();
      if (decision !== "keep")
        fireEvent.change(picker, { target: { value: decision === "clear" ? "" : "Restaurant" } });
      fireEvent.click(screen.getByRole("button", { name: /Apply 1 update/i }));
      expect(onApply).toHaveBeenCalledWith(
        [
          {
            txId: "skip",
            matchAction: "existing:existing",
            tag:
              decision === "keep" ? "Retired category" : decision === "clear" ? null : "Restaurant",
            ...(decision === "keep" ? { tagAction: "keep" } : {}),
            ...(decision === "set" ? { tagItemId: "live-restaurant" } : {}),
          },
        ],
        [0]
      );
    }
  );

  it.each(["keep", "clear", "set"])(
    "refreshes retained categories without replacing explicit %s or expanding the reviewed collision pool",
    (decision) => {
      const original = tx("existing", "Cafe", {
        tag: "Restaurant",
        __budgetAvailableTags: ["Restaurant", "Mercado", "Transport"],
        __budgetTagItemIds: {
          Restaurant: "live-restaurant",
          Mercado: "live-market",
          Transport: "live-transport",
        },
      });
      const props = {
        open: true,
        onClose: vi.fn(),
        onApply: vi.fn(),
        transactions: [tx("parsed", "Cafe")],
        existingTransactions: [original],
        suggestions: new Map(),
        availableTags: ["Restaurant", "Mercado", "Transport"],
      };
      const view = render(<ImportReviewModal {...props} />);
      fireEvent.change(screen.getByLabelText(/Resolve duplicate match for Cafe/), {
        target: { value: "existing:existing" },
      });
      if (decision !== "keep")
        fireEvent.change(screen.getByLabelText("Tag for Cafe"), {
          target: { value: decision === "clear" ? "" : "Transport" },
        });
      view.rerender(
        <ImportReviewModal
          {...props}
          currentTransactions={[
            {
              ...original,
              tag: "Mercado",
              tagItemId: "live-market",
              __budgetAvailableTags: ["Mercado", "Transport"],
              __budgetTagItemIds: { Mercado: "live-market", Transport: "replacement-transport" },
            },
            tx("not-reviewed", "Cafe", { tag: "Mercado" }),
          ]}
        />
      );
      expect(screen.getByLabelText("Tag for Cafe")).toHaveValue(
        decision === "keep" ? "Mercado" : decision === "clear" ? "" : "Transport"
      );
      expect(
        within(screen.getByLabelText(/Resolve duplicate match for Cafe/)).getAllByRole("option")
      ).toHaveLength(3);
      fireEvent.click(screen.getByRole("button", { name: /Apply 1 update/i }));
      expect(props.onApply).toHaveBeenCalledWith(
        [
          {
            txId: "parsed",
            matchAction: "existing:existing",
            tag: decision === "keep" ? "Mercado" : decision === "clear" ? null : "Transport",
            ...(decision === "keep" ? { tagAction: "keep", tagItemId: "live-market" } : {}),
            ...(decision === "set" ? { tagItemId: "live-transport" } : {}),
          },
        ],
        [0]
      );
    }
  );

  it("requires an explicit decision for an ambiguous same-day duplicate", () => {
    const onApply = vi.fn();
    renderModal({
      transactions: [tx("parsed", "Cafe", { description: "second purchase" })],
      existingTransactions: [tx("existing", "Cafe", { description: "first purchase" })],
      onApply,
    });

    const apply = screen.getByRole("button", { name: /Apply 1 update/ });
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Resolve duplicate match for Cafe/), {
      target: { value: "new" },
    });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith([{ txId: "parsed", tag: null, matchAction: "new" }], [0]);
  });

  it("traps focus, closes on Escape, and restores the prior trigger", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Upload trigger";
    document.body.appendChild(trigger);
    trigger.focus();
    const onClose = vi.fn();
    const view = renderModal({ transactions: [tx("row", "Cafe")], onClose });

    const close = screen.getByRole("button", { name: "Close import review" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
