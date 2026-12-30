import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ImportModal, { classOptionsFrom } from "../features/networth/ibkr/ImportModal";

function parsed(positions, overrides = {}) {
  const cashBase = Object.prototype.hasOwnProperty.call(overrides, "cashBase")
    ? overrides.cashBase
    : 100;
  const expected = Number.isFinite(cashBase)
    ? cashBase + positions.reduce((sum, row) => sum + Number(row.currentValue || 0), 0)
    : null;
  return {
    accountId: "U9000017",
    baseCurrency: "EUR",
    statementDate: "2026-05-13",
    statementId: "a".repeat(64),
    positions,
    forex: [],
    cashBase,
    statementFxRates: { "USD/EUR": 1 },
    nav: { currentTotal: expected, accrualsTotal: 0, expected, rows: [] },
    warnings: [],
    ...overrides,
  };
}

const pos = (ticker, currency = "USD", overrides = {}) => ({
  ticker,
  currency,
  qty: 10,
  costBasis: 1000,
  currentValue: 1200,
  assetCategory: "Stocks",
  ...overrides,
});

const holding = (id, ticker, currency = "USD", overrides = {}) => ({
  id,
  ticker,
  currency,
  qty: 10,
  costBasis: 1000,
  currentValue: 1200,
  ...overrides,
});

const account = {
  id: "acct-1",
  name: "IBKR",
  baseCurrency: "EUR",
  cash: 100,
  cashCurrency: "EUR",
  assetClasses: [{ id: "cls-stock", name: "Stocks", holdings: [] }],
  brokerBinding: { provider: "ibkr", accountId: "U9000017" },
};
const POSITION_FINGERPRINT = "synthetic-position-fingerprint";

function modal(props = {}) {
  return (
    <ImportModal
      open
      onClose={vi.fn()}
      account={account}
      parsed={parsed([pos("AAPL")])}
      allHoldings={[]}
      availableAssetClasses={[{ id: "cls-stock", name: "Stocks" }]}
      onApply={vi.fn()}
      target={{
        snapshotId: "snap-1",
        snapshotDate: "2026-05-13",
        accountId: "acct-1",
        positionsFingerprint: POSITION_FINGERPRINT,
      }}
      fxRates={{ "USD/EUR": { rate: 1, requestedDate: "2026-05-13" } }}
      {...props}
    />
  );
}

function renderModal(props = {}) {
  return render(modal(props));
}

beforeEach(() => {
  cleanup();
});

describe("ImportModal", () => {
  it("warns about statement day 2026-05-14 and enables Apply after explicit account confirmation", () => {
    const statementDate = "2026-05-14";
    const onApply = vi.fn();
    renderModal({
      account: { ...account, brokerBinding: undefined },
      parsed: parsed([], { statementDate }),
      onApply,
    });
    const apply = screen.getByRole("button", { name: /Apply .* imports/i });
    expect(apply).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/confirm.*account/i);
    fireEvent.click(screen.getByRole("checkbox", { name: /U9000017/ }));
    expect(apply).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    const warning = screen.getByTestId("ibkr-date-warning");
    expect(warning).toHaveAttribute("role", "status");
    expect(warning).toHaveTextContent(statementDate);
    expect(warning).toHaveTextContent("2026-05-13");
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        trust: expect.objectContaining({
          statementDate,
          snapshotDate: "2026-05-13",
          firstLinkConfirmed: true,
        }),
      })
    );
  });

  it("does not warn about equal dates or repeat confirmation for a remembered account", () => {
    renderModal({ parsed: parsed([]) });
    expect(screen.queryByTestId("ibkr-date-warning")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: /Apply .* imports/i })).toBeEnabled();
  });

  it.each([
    [{ accountId: "U9000099" }, /different IBKR account/i],
    [{ statementId: "" }, /statement identity/i],
    [{ statementDate: "2026-02-30" }, /valid.*date/i],
    [{ warnings: ["Incomplete position"] }, /parser warnings/i],
  ])("names the actual blocker for %j", (overrides, reason) => {
    renderModal({ parsed: parsed([], { statementDate: "2026-05-12", ...overrides }) });
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
    expect(screen.getByRole("button", { name: /Apply .* imports/i })).toBeDisabled();
  });

  it("keeps the date warning and confirmation privacy-safe", () => {
    renderModal({
      privacy: true,
      account: { ...account, brokerBinding: undefined },
      parsed: parsed([], { statementDate: "2026-05-12" }),
    });
    expect(screen.getByTestId("ibkr-date-warning")).toHaveTextContent(/dates differ/i);
    expect(document.body).not.toHaveTextContent("2026-05-12");
    expect(document.body).not.toHaveTextContent("2026-05-13");
    expect(document.body).not.toHaveTextContent("U9000017");
  });

  it("keeps a real account-local asset class id when the global pool has the same name", () => {
    expect(
      classOptionsFrom({ assetClasses: [{ id: "cls-real", name: "Stocks", holdings: [] }] }, [
        "Stocks",
        "Bonds",
      ])
    ).toEqual([
      {
        token: "asset-class-option-0",
        name: "Stocks",
        choice: { kind: "existing", assetClassId: "cls-real" },
      },
      {
        token: "asset-class-option-1",
        name: "Bonds",
        choice: { kind: "create", name: "Bonds" },
      },
    ]);
  });

  it("renders parsed result with an empty account as New positions", () => {
    renderModal({ parsed: parsed([pos("AAPL"), pos("VUSA", "EUR")]), allHoldings: [] });

    expect(screen.getByRole("dialog", { name: /Import IBKR Statement/i })).toBeInTheDocument();
    expect(screen.getByText("New positions (2)")).toBeInTheDocument();
    expect(screen.getByText("AAPL")).toBeInTheDocument();
    expect(screen.getByText("VUSA")).toBeInTheDocument();
  });

  it("renders matched holdings with a Matched count", () => {
    renderModal({ parsed: parsed([pos("AAPL")]), allHoldings: [holding("h1", "AAPL")] });

    expect(screen.getByText("Matched positions (1)")).toBeInTheDocument();
  });

  it("counts a matched known-zero cost basis import as an applyable update", () => {
    const onApply = vi.fn();
    renderModal({
      parsed: parsed([pos("AAPL", "USD", { costBasis: 0 })]),
      allHoldings: [holding("h1", "AAPL", "USD", { costBasis: 0 })],
      onApply,
    });

    expect(screen.getByRole("button", { name: /Apply 1 imports/i })).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /Apply 1 imports/i }));

    expect(onApply.mock.calls[0][0].matched).toEqual([
      {
        holdingId: "h1",
        duplicateHoldingIds: [],
        patch: { qty: 10, costBasis: 0, currentValue: 1200 },
      },
    ]);
  });

  it("disables Apply until every New row has a class", () => {
    renderModal({ parsed: parsed([pos("AAPL")]), allHoldings: [] });

    expect(screen.getByRole("button", { name: /Apply 1 imports/i })).toBeDisabled();
  });

  it("routes a name-based global pool choice through create-or-reuse in the apply plan", () => {
    const onApply = vi.fn();
    renderModal({
      account: { ...account, assetClasses: [] },
      availableAssetClasses: ["Stocks", "Bonds"],
      parsed: parsed([pos("AAPL")]),
      allHoldings: [],
      onApply,
    });

    const picker = screen.getByLabelText("Asset class for AAPL");
    const stocks = [...picker.options].find((option) => option.textContent === "Stocks");
    fireEvent.change(picker, { target: { value: stocks.value } });
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 imports/i }));

    expect(onApply.mock.calls[0][0].new).toEqual([
      {
        ticker: "AAPL",
        currency: "USD",
        qty: 10,
        costBasis: 1000,
        currentValue: 1200,
        classChoice: { kind: "create", name: "Stocks" },
      },
    ]);
  });

  it('supports "+ Create..." with a required class name in the apply plan', () => {
    const onApply = vi.fn(() => "request-create");
    const onClose = vi.fn();
    renderModal({
      parsed: parsed([pos("MSFT")]),
      allHoldings: [],
      onApply,
      onClose,
    });

    const picker = screen.getByLabelText("Asset class for MSFT");
    const create = [...picker.options].find((option) => /create/i.test(option.textContent));
    fireEvent.change(picker, { target: { value: create.value } });
    expect(screen.getByRole("button", { name: /Apply 1 imports/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("New class name for MSFT"), {
      target: { value: "Growth" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 imports/i }));

    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        matched: [],
        new: [
          {
            ticker: "MSFT",
            currency: "USD",
            qty: 10,
            costBasis: 1000,
            currentValue: 1200,
            classChoice: { kind: "create", name: "Growth" },
          },
        ],
        removed: [],
      })
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("blocks Apply until every removed holding is explicitly deleted", () => {
    const onApply = vi.fn();
    renderModal({
      parsed: parsed([]),
      allHoldings: [holding("h-old", "OLD")],
      onApply,
    });

    expect(screen.getByRole("button", { name: /Apply 0 imports/i })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /keep/i })).toBeNull();
    expect(screen.getByText(/complete statement requires positions absent/i)).toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("discloses and counts every duplicate-lot record deleted by consolidation", () => {
    renderModal({
      parsed: parsed([pos("AAPL")]),
      allHoldings: [
        holding("h1", "AAPL", "USD", { classId: "class-a", className: "Stocks" }),
        holding("h2", "AAPL", "USD", { classId: "class-b", className: "Legacy lots" }),
      ],
    });

    expect(screen.getByText(/deletes 1 duplicate lot record.*legacy lots/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Apply 2 imports/i })).not.toBeDisabled();
  });

  it("includes delete action after toggling a removed holding to Delete", () => {
    const onApply = vi.fn();
    renderModal({
      parsed: parsed([]),
      allHoldings: [holding("h-old", "OLD")],
      onApply,
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete OLD" }));
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 imports/i }));

    expect(onApply.mock.calls[0][0].removed).toEqual([{ holdingId: "h-old", action: "delete" }]);
  });

  it("calls onClose and not onApply when Cancel is clicked", () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    renderModal({ onApply, onClose });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("closes only after the authoritative apply outcome confirms the statement", () => {
    const onApply = vi.fn(() => "request-1");
    const onClose = vi.fn();
    const props = {
      parsed: parsed([
        pos("AAPL", "USD", { qty: 12, costBasis: 1100, currentValue: 1300 }),
        pos("MSFT", "USD"),
      ]),
      allHoldings: [holding("h-aapl", "AAPL"), holding("h-old", "OLD")],
      onApply,
      onClose,
    };
    const view = renderModal(props);

    const picker = screen.getByLabelText("Asset class for MSFT");
    const stocks = [...picker.options].find((option) => option.textContent === "Stocks");
    fireEvent.change(picker, { target: { value: stocks.value } });
    fireEvent.click(screen.getByRole("button", { name: "Delete OLD" }));
    fireEvent.click(screen.getByRole("button", { name: /Apply 3 imports/i }));

    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        matched: [
          {
            holdingId: "h-aapl",
            duplicateHoldingIds: [],
            patch: { qty: 12, costBasis: 1100, currentValue: 1300 },
          },
        ],
        new: [
          {
            ticker: "MSFT",
            currency: "USD",
            qty: 10,
            costBasis: 1000,
            currentValue: 1200,
            classChoice: { kind: "existing", assetClassId: "cls-stock" },
          },
        ],
        removed: [{ holdingId: "h-old", action: "delete" }],
        trust: expect.objectContaining({ positionsFingerprint: POSITION_FINGERPRINT }),
      })
    );
    expect(onClose).not.toHaveBeenCalled();

    view.rerender(
      modal({
        ...props,
        applyOutcome: { requestId: "request-1", status: "applied", reason: null },
      })
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("retains a stale preview and announces the rejected outcome", () => {
    const onApply = vi.fn(() => "request-stale");
    const onClose = vi.fn();
    const props = { onApply, onClose };
    const view = renderModal(props);

    const picker = screen.getByLabelText("Asset class for AAPL");
    const stocks = [...picker.options].find((option) => option.textContent === "Stocks");
    fireEvent.change(picker, { target: { value: stocks.value } });
    fireEvent.click(screen.getByRole("button", { name: /Apply 1 imports/i }));
    view.rerender(
      modal({
        ...props,
        applyOutcome: {
          requestId: "request-stale",
          status: "rejected",
          reason: "stale_preview",
        },
      })
    );

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/preview is stale/i)).toHaveAttribute("role", "alert");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  describe("Cash from NAV row", () => {
    const cashAccount = (cash, cashCurrency = "EUR") => ({
      id: "acct-1",
      name: "IBKR",
      cash,
      cashCurrency,
      baseCurrency: cashCurrency,
      assetClasses: [{ id: "cls-stock", name: "Stocks", holdings: [] }],
    });

    const parsedWithCash = (cashBase, overrides = {}) => ({
      ...parsed([]),
      cashBase,
      nav: { currentTotal: cashBase, accrualsTotal: 0, expected: cashBase, rows: [] },
      ...overrides,
    });

    it("renders the Cash section with before → after when amount changes", () => {
      renderModal({
        account: cashAccount(100, "EUR"),
        parsed: parsedWithCash(250.5),
      });

      expect(screen.getByText(/Cash \(from Net Asset Value\) \(1\)/i)).toBeInTheDocument();
      const row = screen.getByTestId("ibkr-cash-row");
      expect(row).toHaveTextContent("update");
      expect(row.textContent).toMatch(/100/);
      expect(row.textContent).toMatch(/250/);
    });

    it("renders Cash section with count 0 when cash matches NAV exactly", () => {
      renderModal({
        account: cashAccount(250.5, "EUR"),
        parsed: parsedWithCash(250.5),
      });

      expect(screen.getByText(/Cash \(from Net Asset Value\) \(0\)/i)).toBeInTheDocument();
      const row = screen.getByTestId("ibkr-cash-row");
      expect(row).toHaveTextContent("no change");
    });

    it("discloses an unknown-to-known-zero cash transition", () => {
      renderModal({
        account: { ...cashAccount(null, "EUR"), cashKnown: true },
        parsed: parsedWithCash(0),
      });

      expect(screen.getByText(/Cash \(from Net Asset Value\) \(1\)/i)).toBeInTheDocument();
      const row = screen.getByTestId("ibkr-cash-row");
      expect(row).toHaveTextContent("Unavailable");
      expect(row).toHaveTextContent("update");
    });

    it("flags a currency change as a delta even when amounts coincide", () => {
      renderModal({
        account: cashAccount(250, "USD"),
        parsed: parsedWithCash(250, { baseCurrency: "EUR" }),
      });

      expect(screen.getByText(/Cash \(from Net Asset Value\) \(1\)/i)).toBeInTheDocument();
      const row = screen.getByTestId("ibkr-cash-row");
      expect(row.textContent).toMatch(/USD/);
      expect(row.textContent).toMatch(/EUR/);
    });

    it("does NOT render the Cash section when the parser produced no cashBase", () => {
      renderModal({
        account: cashAccount(100, "EUR"),
        parsed: { ...parsed([]), cashBase: null },
      });

      expect(screen.queryByText(/Cash \(from Net Asset Value\)/i)).toBeNull();
      expect(screen.queryByTestId("ibkr-cash-row")).toBeNull();
    });

    it("reports missing statement cash as unavailable and keeps Apply disabled", () => {
      renderModal({
        account,
        parsed: {
          ...parsed([]),
          cashBase: null,
          nav: { currentTotal: 0, accrualsTotal: 0, expected: 0, rows: [] },
        },
      });

      expect(screen.getByTestId("ibkr-nav-reconcile-banner")).toHaveTextContent(/statement cash/i);
      expect(screen.getByRole("button", { name: /apply/i })).toBeDisabled();
    });

    it("does not infer a missing statement base currency from the account or report", () => {
      const onApply = vi.fn();
      renderModal({
        account: {
          ...cashAccount(100, "EUR"),
          brokerBinding: { provider: "ibkr", accountId: "U9000017" },
        },
        parsed: parsedWithCash(100, { baseCurrency: null }),
        baseCurrency: "EUR",
        onApply,
      });

      const apply = screen.getByRole("button", { name: /apply/i });
      expect(apply).toBeDisabled();
      fireEvent.click(apply);
      expect(onApply).not.toHaveBeenCalled();
    });

    it("includes the cash change in the apply count when it will move", () => {
      renderModal({
        account: cashAccount(100, "EUR"),
        parsed: parsedWithCash(250.5),
      });

      expect(screen.getByRole("button", { name: /Apply 1 imports/i })).toBeInTheDocument();
    });
  });

  describe("NAV reconciliation banner", () => {
    it("renders an ok banner when the imported subtotal reconciles to NAV", () => {
      renderModal({
        parsed: parsed([pos("AAPL", "USD", { currentValue: 1000 })], {
          cashBase: 100,
          statementFxRates: { "USD/EUR": 0.9 },
          nav: { currentTotal: 1000, accrualsTotal: 0, expected: 1000, rows: [] },
        }),
        baseCurrency: "EUR",
        fxRates: { "USD/EUR": 0.9 },
      });

      expect(screen.getByText(/Reconciles with IBKR NAV/i)).toBeInTheDocument();
    });

    it("renders a warning banner when the imported subtotal diverges from NAV", () => {
      renderModal({
        parsed: parsed([pos("AAPL", "EUR", { currentValue: 800 })], {
          cashBase: 100,
          nav: { currentTotal: 1000, accrualsTotal: 0, expected: 1000, rows: [] },
        }),
        baseCurrency: "EUR",
        fxRates: {},
      });

      const banner = screen.getByTestId("ibkr-nav-reconcile-banner");
      expect(banner).toHaveTextContent(/Imported total/i);
      expect(banner).toHaveTextContent(/differs from NAV/i);
    });

    it("renders an unavailable note when NAV exists but position FX is missing", () => {
      renderModal({
        parsed: parsed([pos("AAPL", "USD", { currentValue: 900 })], {
          cashBase: 100,
          statementFxRates: {},
          nav: { currentTotal: 1000, accrualsTotal: 0, expected: 1000, rows: [] },
        }),
        baseCurrency: "EUR",
        fxRates: {},
      });

      expect(screen.getByText(/NAV reconciliation unavailable/i)).toHaveTextContent(/USD/);
    });

    it("hides the banner when the NAV Total row is unavailable", () => {
      renderModal({
        parsed: parsed([pos("AAPL", "EUR", { currentValue: 900 })], {
          cashBase: 100,
          nav: { currentTotal: null, accrualsTotal: 0, expected: null, rows: [] },
        }),
        baseCurrency: "EUR",
        fxRates: {},
      });

      expect(screen.queryByTestId("ibkr-nav-reconcile-banner")).toBeNull();
    });
  });

  it("masks statement identity, positions, exact values, and warning details in privacy mode", () => {
    renderModal({
      privacy: true,
      parsed: parsed([pos("PRIVATE-TICKER", "USD", { currentValue: 987654.32 })], {
        warnings: ["Private parser detail 12345"],
      }),
    });

    expect(document.body).not.toHaveTextContent("U9000017");
    expect(document.body).not.toHaveTextContent("2026-05-13");
    expect(document.body).not.toHaveTextContent("PRIVATE-TICKER");
    expect(document.body).not.toHaveTextContent("987654.32");
    expect(document.body).not.toHaveTextContent("Private parser detail 12345");
    expect(document.body).toHaveTextContent("Import warnings present");
  });
});
