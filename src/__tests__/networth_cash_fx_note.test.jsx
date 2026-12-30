import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import CashFxNote from "../features/networth/CashFxNote";
import formatCashAmount from "../features/networth/formatCashAmount";
import { convertAmount } from "../features/networth/aggregateHoldings";
import { applyLang, T } from "../i18n";

const quote = (rate, date = "2026-01-30") => ({ rate, date, requestedDate: "2026-01-31" });
const props = {
  amount: 3000,
  currency: "USD",
  base: "EUR",
  snapshotDate: "2026-01-31",
  fxRates: { "EUR/USD": quote(1.2) },
};
afterEach(() => {
  cleanup();
  applyLang("en");
});

it("shows the cash-only converted value, inverse rate and observation day, not snapshot day", () => {
  applyLang("en");
  render(<CashFxNote {...props} />);
  expect(screen.getByTestId("cash-fx-note")).toHaveTextContent("2.5K EUR");
  expect(screen.getByTestId("cash-fx-note")).not.toHaveTextContent("€");
  expect(screen.queryByText("1 USD ≈ 0.833333 EUR")).not.toBeInTheDocument();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /Cash conversion/ }));
  expect(screen.getByText("1 USD ≈ 0.833333 EUR")).toBeInTheDocument();
  expect(screen.getByText("FX · Jan 30, 2026")).toBeInTheDocument();
  expect(screen.getByTestId("cash-fx-details").children).toHaveLength(2);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});

it("shows only the winning direct quote and ignores unrelated later observations", () => {
  render(
    <CashFxNote
      {...props}
      fxRates={{
        "USD/EUR": quote(0.8),
        "EUR/USD": quote(1.2, "2026-01-31"),
        "EUR/CHF": quote(0.9, "2026-01-31"),
      }}
    />
  );
  expect(screen.getByTestId("cash-fx-note")).toHaveTextContent("2.4K EUR");
  fireEvent.click(screen.getByRole("button", { name: /Cash conversion/ }));
  expect(screen.getByText("FX · Jan 30, 2026")).toBeInTheDocument();
});

it("discloses every cross-rate observation instead of assigning the newest date to all legs", () => {
  render(
    <CashFxNote
      {...props}
      fxRates={{
        "USD/GBP": quote(0.5, "2026-01-29"),
        "GBP/EUR": quote(2),
        "EUR/CHF": quote(0.9, "2026-01-31"),
      }}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: /Cash conversion/ }));
  expect(screen.getByText("FX · Jan 29, 2026 – Jan 30, 2026")).toBeInTheDocument();
  expect(screen.getByRole("tooltip")).toHaveTextContent("1 USD ≈ 1 EUR");
  expect(screen.getByRole("tooltip")).not.toHaveTextContent("EUR/CHF");
});

it.each([
  {},
  { "EUR/USD": 1.2 },
  { "EUR/USD": { rate: 1.2, requestedDate: "2026-01-31" } },
  { "EUR/USD": quote(1.2, "2026-02-01") },
  { "EUR/USD": { ...quote(1.2), requestedDate: "2026-01-29" } },
  { "USD/GBP": quote(0.5), "GBP/EUR": quote(2), "USD/CHF": quote(0.5), "CHF/EUR": quote(3) },
])("keeps missing, legacy, stale, future or ambiguous FX unavailable: %j", (fxRates) => {
  render(<CashFxNote {...props} fxRates={fxRates} />);
  expect(screen.getByTestId("cash-fx-note")).toHaveTextContent("— EUR");
  expect(screen.getByText(T.netWorth.holdings.cashFxUnavailable)).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("keeps a genuine zero distinct from unknown cash", () => {
  const { rerender } = render(<CashFxNote {...props} amount={0} />);
  expect(screen.getByTestId("cash-fx-note")).toHaveTextContent("0 EUR");
  rerender(<CashFxNote {...props} amount={null} />);
  expect(screen.getByTestId("cash-fx-note")).toHaveTextContent("— EUR");
  expect(screen.getByTestId("cash-fx-note")).not.toHaveTextContent("0 EUR");
});

it("updates locale live, then removes all converted values and tooltip content for privacy", () => {
  const { rerender } = render(<CashFxNote {...props} />);
  applyLang("pt-BR");
  rerender(<CashFxNote {...props} />);
  expect(screen.getByTestId("cash-fx-note")).toHaveTextContent("2,5 mil");
  fireEvent.click(screen.getByRole("button", { name: /Conversão do caixa/ }));
  expect(screen.getByRole("tooltip")).toHaveTextContent("0,833333 EUR");
  rerender(<CashFxNote {...props} privacy />);
  expect(screen.queryByTestId("cash-fx-note")).not.toBeInTheDocument();
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});

it("omits redundant conversion for same-currency cash", () => {
  render(<CashFxNote {...props} currency="EUR" />);
  expect(screen.queryByTestId("cash-fx-note")).not.toBeInTheDocument();
});

it("reports the union of agreeing shortest routes without altering canonical values or default shape", () => {
  const rates = {
    "USD/GBP": quote(0.5),
    "GBP/EUR": quote(2),
    "USD/CHF": quote(0.25),
    "CHF/EUR": quote(4),
  };
  for (const entries of [Object.entries(rates), Object.entries(rates).reverse()]) {
    const fx = Object.fromEntries(entries);
    expect(convertAmount(3000, "USD", "EUR", fx)).toEqual({ ok: true, value: 3000 });
    expect(convertAmount(3000, "USD", "EUR", fx, { includeQuotePairs: true })).toEqual({
      ok: true,
      value: 3000,
      quotePairs: ["CHF/EUR", "GBP/EUR", "USD/CHF", "USD/GBP"],
    });
  }
});

it("never turns a very small positive rate into a displayed zero", () => {
  render(<CashFxNote {...props} fxRates={{ "USD/EUR": quote(1e-8) }} />);
  fireEvent.click(screen.getByRole("button", { name: /Cash conversion/ }));
  expect(screen.getByText("1 USD ≈ 0.00000001 EUR")).toBeInTheDocument();
});

it.each([
  [3000, "3.0K"],
  [-12500, "-12.5K"],
  [999.25, "999.25"],
  [0, "0"],
  [null, "—"],
])("shares display precision for native and converted cash: %s", (value, expected) => {
  expect(formatCashAmount(value)).toBe(expected);
});
