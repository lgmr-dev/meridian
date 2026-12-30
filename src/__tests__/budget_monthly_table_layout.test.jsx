import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import BudgetMonthlyView from "../features/budget/BudgetMonthlyView";
import { I18nProvider } from "../hooks/useI18n";
import { applyLang } from "../i18n";

afterEach(() => {
  localStorage.removeItem("meridian:lang");
  act(() => applyLang("en"));
});

function dispatchLanguageChange(lang) {
  act(() => {
    window.dispatchEvent(
      new window.StorageEvent("storage", {
        key: "meridian:lang",
        newValue: JSON.stringify(lang),
      })
    );
  });
}

function budgetConfig() {
  return {
    cfg: {
      baseCurrency: "EUR",
      fxRates: { "BRL/EUR": 0.165 },
      fxRatesByDate: {},
      availableTags: [],
    },
    addTransactions: vi.fn(),
    updateTransaction: vi.fn(),
    removeTransaction: vi.fn(),
    updateManualEntry: vi.fn(),
  };
}

function yearData() {
  return {
    type: "dynamic",
    groups: [
      {
        name: "Expenses",
        type: "expense",
        categories: [
          {
            name: "Health",
            items: [{ name: "Synthetic Supplement" }, { name: "Vitamins" }],
          },
        ],
      },
    ],
    months: {
      1: {
        transactions: [
          {
            id: "tx-1",
            date: "2026-01-03",
            bank: "DKB",
            payee: "Synthetic Supplement",
            description: "Synthetic cover (travel, liability, plan)",
            amount: -42.5,
            currency: "EUR",
            tag: "Synthetic Supplement",
            note: "Long note that should truncate inside the fixed-width note column",
          },
        ],
        manualEntries: {},
      },
    },
  };
}

function incarnatedYearData(incarnationId, createdAt, itemSuffix) {
  const data = yearData();
  data.incarnationId = incarnationId;
  data.incarnationCreatedAt = createdAt;
  data.groups[0].id = `group-${itemSuffix}`;
  data.groups[0].updatedAt = createdAt;
  data.groups[0].categories[0].id = `category-${itemSuffix}`;
  data.groups[0].categories[0].updatedAt = createdAt;
  data.groups[0].categories[0].items[0].id = `item-enzymes-${itemSuffix}`;
  data.groups[0].categories[0].items[0].updatedAt = createdAt;
  data.groups[0].categories[0].items[1].id = `item-vitamins-${itemSuffix}`;
  data.groups[0].categories[0].items[1].updatedAt = createdAt;
  return data;
}

describe("Budget monthly table layout", () => {
  it.each(["en", "pt-BR"].flatMap((lang) => [1e-7, 1e21].map((value) => ({ lang, value }))))(
    "edits a round-trippable decimal amount at $value in $lang",
    ({ lang, value }) => {
      localStorage.setItem("meridian:lang", JSON.stringify(lang));
      const data = yearData();
      data.months[1].transactions[0].amount = value;
      const config = budgetConfig();
      render(
        <I18nProvider>
          <BudgetMonthlyView
            config={config}
            year={2026}
            yearData={data}
            selectedMonth={1}
            setSelectedMonth={vi.fn()}
          />
        </I18nProvider>
      );
      const editor = screen.getByLabelText(lang === "en" ? "Amount" : "Valor");
      expect(editor.value).not.toMatch(/[eE]/);
      fireEvent.focus(editor);
      fireEvent.change(editor, { target: { value: editor.value.replace("1", "2") } });
      fireEvent.blur(editor);
      expect(config.updateTransaction).toHaveBeenCalledWith(
        2026,
        1,
        "tx-1",
        { amount: value * 2 },
        expect.objectContaining({
          year: 2026,
          month: 1,
          txId: "tx-1",
          expectedCurrency: "EUR",
          expectedYearIncarnation: "legacy",
        })
      );
    }
  );

  it("marks manual, import, and repair-only month activity accessibly", () => {
    const data = yearData();
    data.months[2] = {
      transactions: [],
      manualEntries: { "Synthetic Supplement": -10 },
      imports: [],
    };
    data.months[3] = { transactions: [], manualEntries: {}, imports: [{ id: "batch-1" }] };
    const config = budgetConfig();
    config.cfg.tagHealthWarnings = [{ year: 2026, month: 4 }];

    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={data}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    expect(
      screen.getByRole("button", { name: "February — has Budget activity" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "March — has Budget activity" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "April — has Budget activity" })).toBeInTheDocument();
  });

  it("resets a stale bank filter before rendering a newly selected bankless month", () => {
    const data = yearData();
    data.months[1].transactions.push({
      ...data.months[1].transactions[0],
      id: "tx-2",
      bank: "N26",
      payee: "Second bank",
    });
    data.months[2] = {
      transactions: [
        {
          ...data.months[1].transactions[0],
          id: "tx-bankless",
          date: "2026-02-03",
          bank: "",
          payee: "Bankless row",
        },
      ],
      manualEntries: {},
    };
    const props = {
      config: budgetConfig(),
      year: 2026,
      yearData: data,
      setSelectedMonth: vi.fn(),
    };
    const { rerender } = render(<BudgetMonthlyView {...props} selectedMonth={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Bank: DKB" }));
    expect(screen.queryByText("Second bank")).not.toBeInTheDocument();

    rerender(<BudgetMonthlyView {...props} selectedMonth={2} />);

    expect(screen.getByLabelText("Payee")).toHaveValue("Bankless row");
    expect(screen.queryByRole("button", { name: "Bank: DKB" })).not.toBeInTheDocument();
  });

  it("isolates a transaction bank whose name matches the all-banks label", async () => {
    localStorage.setItem("meridian:lang", JSON.stringify("en"));
    const data = yearData();
    data.months[1].transactions[0].bank = "All";
    data.months[1].transactions[0].payee = "Literal bank";
    data.months[1].transactions.push({
      ...data.months[1].transactions[0],
      id: "tx-other-bank",
      bank: "N26",
      payee: "Other bank",
    });
    const props = {
      config: budgetConfig(),
      year: 2026,
      yearData: data,
      selectedMonth: 1,
      setSelectedMonth: vi.fn(),
    };
    const rendered = render(<BudgetMonthlyView {...props} />);

    const union = screen.getByRole("button", { name: "All" });
    const literalBank = screen.getByRole("button", { name: "Bank: All" });
    fireEvent.click(literalBank);
    expect(screen.getAllByLabelText("Payee")).toHaveLength(1);
    expect(screen.getByLabelText("Payee")).toHaveValue("Literal bank");
    expect(literalBank).toHaveAttribute("aria-pressed", "true");
    expect(union).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(union);
    expect(screen.getAllByLabelText("Payee")).toHaveLength(2);

    act(() => applyLang("pt-BR"));
    rendered.rerender(<BudgetMonthlyView {...props} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Todos" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Banco: All" })).toBeInTheDocument();
    });
  });

  it("names the active base currency in the transaction help", () => {
    const config = budgetConfig();
    config.cfg.baseCurrency = "USD";
    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Information" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent("USD is used directly");
  });

  it("keeps converted-currency rows visually aligned and shows base-currency detail", () => {
    const data = yearData();
    data.months[1].transactions[0] = {
      ...data.months[1].transactions[0],
      amount: -100,
      currency: "BRL",
      date: "2026-01-03",
    };
    const config = budgetConfig();
    config.cfg.fxRatesByDate = {
      "BRL/EUR": {
        "2026-01-03": {
          rate: 0.165,
          date: "2026-01-02",
          fetchedAt: "2026-01-03T12:00:00.000Z",
        },
      },
    };

    const { updateTransaction } = config;

    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={data}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    expect(screen.queryByText("★")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Amount")).toHaveValue("-100");
    expect(screen.getByText("EUR (16.50) · × 0.1650 · 2026-01-02")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "-200.00" } });
    expect(updateTransaction).not.toHaveBeenCalled();
    fireEvent.blur(screen.getByLabelText("Amount"));
    expect(updateTransaction).toHaveBeenCalledWith(
      2026,
      1,
      "tx-1",
      expect.objectContaining({ amount: -200 }),
      expect.objectContaining({
        year: 2026,
        month: 1,
        txId: "tx-1",
        expectedCurrency: "BRL",
        expectedYearIncarnation: "legacy",
      })
    );
  });

  it.each([0, 3])(
    "keeps the raw amount editable with missing FX after %i failed attempts",
    (attempts) => {
      const data = yearData();
      data.months[1].transactions[0] = {
        ...data.months[1].transactions[0],
        amount: -100,
        currency: "BRL",
        date: "2026-01-03",
      };
      const config = budgetConfig();
      config.cfg.fxRatesByDate = {};
      config.fxFetchFailures = { "BRL/EUR|2026-01-03": { attempts } };

      const { updateTransaction } = config;

      const { rerender } = render(
        <BudgetMonthlyView
          config={config}
          year={2026}
          yearData={data}
          selectedMonth={1}
          setSelectedMonth={vi.fn()}
        />
      );

      const amount = screen.getByLabelText("Amount");
      expect(amount).toHaveValue("-100");
      expect(amount).not.toBeDisabled();
      if (attempts < 3) {
        expect(
          screen.getByText(/BRL \(100\.00\).*Loading dated exchange rates/)
        ).toBeInTheDocument();
        expect(screen.getByRole("status")).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      } else {
        expect(screen.getByText(/BRL \(100\.00\).*no dated rate/)).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent(/1 non-base transaction/);
      }

      fireEvent.change(amount, { target: { value: "-250" } });
      expect(updateTransaction).not.toHaveBeenCalled();
      fireEvent.blur(amount);
      expect(updateTransaction).toHaveBeenCalledWith(
        2026,
        1,
        "tx-1",
        expect.objectContaining({ amount: -250 }),
        expect.objectContaining({
          year: 2026,
          month: 1,
          txId: "tx-1",
          expectedCurrency: "BRL",
          expectedYearIncarnation: "legacy",
        })
      );

      config.cfg.fxRatesByDate = {
        "BRL/EUR": {
          "2026-01-03": {
            rate: 0.165,
            date: "2026-01-02",
            fetchedAt: "2026-01-03T10:00:00.000Z",
          },
        },
      };
      rerender(
        <BudgetMonthlyView
          config={config}
          year={2026}
          yearData={data}
          selectedMonth={1}
          setSelectedMonth={vi.fn()}
        />
      );
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    }
  );

  it("does not reinterpret a focused raw-currency draft when a dated FX rate arrives", () => {
    const data = yearData();
    data.months[1].transactions[0] = {
      ...data.months[1].transactions[0],
      amount: -100,
      currency: "BRL",
      date: "2026-01-03",
    };
    const config = budgetConfig();
    config.cfg.fxRatesByDate = {};
    const props = {
      config,
      year: 2026,
      yearData: data,
      selectedMonth: 1,
      setSelectedMonth: vi.fn(),
    };

    const { rerender } = render(<BudgetMonthlyView {...props} />);
    const amount = screen.getByLabelText("Amount");
    expect(amount).toHaveValue("-100");
    fireEvent.focus(amount);

    config.cfg.fxRatesByDate = {
      "BRL/EUR": { "2026-01-03": { rate: 0.2, date: "2026-01-02" } },
    };
    rerender(<BudgetMonthlyView {...props} />);
    expect(amount).toHaveValue("-100");

    fireEvent.blur(amount);
    expect(config.updateTransaction).not.toHaveBeenCalled();
  });

  it("persists numeric drafts only after a complete valid amount is committed", () => {
    const config = budgetConfig();
    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    const manual = screen.getByLabelText("Manual amount for Health / Synthetic Supplement");
    fireEvent.focus(manual);
    fireEvent.change(manual, { target: { value: "-" } });
    expect(config.updateManualEntry).not.toHaveBeenCalled();
    fireEvent.change(manual, { target: { value: "-25" } });
    expect(config.updateManualEntry).not.toHaveBeenCalled();
    fireEvent.blur(manual);
    expect(config.updateManualEntry).toHaveBeenCalledWith(
      2026,
      1,
      "Synthetic Supplement",
      -25,
      expect.objectContaining({
        expectedItemId: null,
        expectedYearIncarnation: "legacy",
      })
    );

    const amount = screen.getByLabelText("Amount");
    fireEvent.focus(amount);
    fireEvent.change(amount, { target: { value: "12abc" } });
    fireEvent.blur(amount);
    expect(config.updateTransaction).not.toHaveBeenCalled();
    expect(amount).toHaveValue("-42.5");
  });

  it("keeps the edit-session locale when another tab changes language", async () => {
    localStorage.setItem("meridian:lang", JSON.stringify("en"));
    const config = budgetConfig();
    render(
      <I18nProvider>
        <BudgetMonthlyView
          config={config}
          year={2026}
          yearData={yearData()}
          selectedMonth={1}
          setSelectedMonth={vi.fn()}
        />
      </I18nProvider>
    );

    const amount = screen.getByLabelText("Amount");
    fireEvent.focus(amount);
    fireEvent.change(amount, { target: { value: "1,234" } });
    dispatchLanguageChange("pt-BR");
    await waitFor(() => expect(screen.getByLabelText("Valor")).toBe(amount));
    fireEvent.blur(amount);
    expect(config.updateTransaction).toHaveBeenCalledWith(
      2026,
      1,
      "tx-1",
      { amount: 1234 },
      expect.objectContaining({
        year: 2026,
        month: 1,
        txId: "tx-1",
        expectedCurrency: "EUR",
        expectedYearIncarnation: "legacy",
      })
    );

    const manual = screen.getByLabelText("Valor manual de Health / Synthetic Supplement");
    fireEvent.focus(manual);
    fireEvent.change(manual, { target: { value: "1.234" } });
    dispatchLanguageChange("en");
    await waitFor(() =>
      expect(screen.getByLabelText("Manual amount for Health / Synthetic Supplement")).toBe(manual)
    );
    fireEvent.blur(manual);
    expect(config.updateManualEntry).toHaveBeenCalledWith(
      2026,
      1,
      "Synthetic Supplement",
      1234,
      expect.objectContaining({
        expectedItemId: null,
        expectedYearIncarnation: "legacy",
      })
    );
  });

  it("cancels a focused manual draft when its year incarnation is replaced", () => {
    const config = budgetConfig();
    const oldYear = incarnatedYearData("incarnation-old", "2026-08-30T10:00:00.000Z", "old");
    const props = {
      config,
      year: 2026,
      selectedMonth: 1,
      setSelectedMonth: vi.fn(),
    };
    const rendered = render(<BudgetMonthlyView {...props} yearData={oldYear} />);
    const manual = screen.getByLabelText("Manual amount for Health / Synthetic Supplement");
    fireEvent.focus(manual);
    fireEvent.change(manual, { target: { value: "-250" } });

    const replacement = incarnatedYearData("incarnation-new", "2026-08-30T11:00:00.000Z", "new");
    rendered.rerender(<BudgetMonthlyView {...props} yearData={replacement} />);

    expect(config.updateManualEntry).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "A pending Budget action was canceled because its target changed elsewhere."
    );
    expect(screen.getByLabelText("Manual amount for Health / Synthetic Supplement")).not.toBe(
      manual
    );
  });

  it("cancels clear-month confirmation when its year incarnation is replaced", () => {
    const config = budgetConfig();
    config.clearMonth = vi.fn();
    const oldYear = incarnatedYearData("incarnation-old", "2026-08-30T10:00:00.000Z", "old");
    const props = {
      config,
      year: 2026,
      selectedMonth: 1,
      setSelectedMonth: vi.fn(),
    };
    const rendered = render(<BudgetMonthlyView {...props} yearData={oldYear} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear month" }));
    expect(screen.getByText("Clear January 2026?")).toBeInTheDocument();

    const replacement = incarnatedYearData("incarnation-new", "2026-08-30T11:00:00.000Z", "new");
    rendered.rerender(<BudgetMonthlyView {...props} yearData={replacement} />);

    expect(screen.queryByText("Clear January 2026?")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "A pending Budget action was canceled because its target changed elsewhere."
    );
    expect(config.clearMonth).not.toHaveBeenCalled();
  });

  it("cancels clear-month confirmation when month navigation changes its target", () => {
    const config = budgetConfig();
    config.clearMonth = vi.fn();
    const data = yearData();
    data.months[2] = {
      transactions: [{ ...data.months[1].transactions[0], id: "tx-february" }],
      manualEntries: {},
    };
    const props = {
      config,
      year: 2026,
      yearData: data,
      setSelectedMonth: vi.fn(),
    };
    const rendered = render(<BudgetMonthlyView {...props} selectedMonth={1} />);

    fireEvent.click(screen.getByRole("button", { name: "Clear month" }));
    expect(screen.getByText("Clear January 2026?")).toBeInTheDocument();

    rendered.rerender(<BudgetMonthlyView {...props} selectedMonth={2} />);

    expect(screen.queryByText("Clear January 2026?")).not.toBeInTheDocument();
    expect(screen.queryByText("Clear February 2026?")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "A pending Budget action was canceled because its target changed elsewhere."
    );
    expect(screen.getByRole("button", { name: "Clear month" })).toHaveFocus();
    expect(config.clearMonth).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Clear month" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(config.clearMonth).toHaveBeenCalledWith(2026, 2, {
      expectedYearIncarnation: "legacy",
    });
  });

  it("clears a manual amount to zero when its draft is emptied", () => {
    const config = budgetConfig();
    const data = yearData();
    data.months[1].manualEntries = { "Synthetic Supplement": -25 };
    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={data}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    const manual = screen.getByLabelText("Manual amount for Health / Synthetic Supplement");
    fireEvent.focus(manual);
    fireEvent.change(manual, { target: { value: "" } });
    fireEvent.blur(manual);

    expect(config.updateManualEntry).toHaveBeenCalledWith(
      2026,
      1,
      "Synthetic Supplement",
      0,
      expect.objectContaining({
        expectedItemId: null,
        expectedYearIncarnation: "legacy",
      })
    );
  });

  it("does not create a manual tombstone when an untouched empty input blurs", () => {
    const config = budgetConfig();
    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    const manual = screen.getByLabelText("Manual amount for Health / Synthetic Supplement");
    fireEvent.focus(manual);
    fireEvent.blur(manual);

    expect(config.updateManualEntry).not.toHaveBeenCalled();
  });

  it("does not fabricate a transaction subtotal when checked aggregation overflows", () => {
    const config = budgetConfig();
    const data = yearData();
    data.months[1].transactions = [
      { ...data.months[1].transactions[0], id: "tx-overflow-1", amount: 1e308 },
      { ...data.months[1].transactions[0], id: "tx-overflow-2", amount: 1e308 },
    ];
    data.months[1].manualEntries = { "Synthetic Supplement": -1 };

    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={data}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    expect(screen.getByText("tx: —")).toBeInTheDocument();
  });

  it("moves focus into clear-month confirmation and restores it on Escape", () => {
    const config = budgetConfig();
    config.clearMonth = vi.fn();
    render(
      <BudgetMonthlyView
        config={config}
        year={2026}
        yearData={yearData()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    const trigger = screen.getByRole("button", { name: "Clear month" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "No" })).toHaveFocus();

    fireEvent.keyDown(screen.getByText("Clear January 2026?"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Clear month" })).toHaveFocus();
    expect(config.clearMonth).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Clear month" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(config.clearMonth).toHaveBeenCalledWith(2026, 1, {
      expectedYearIncarnation: "legacy",
    });
    expect(screen.getByRole("button", { name: "Clear month" })).toHaveFocus();
  });
});
