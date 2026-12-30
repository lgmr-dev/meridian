import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import AccountDetail from "../features/networth/AccountDetail";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig";
import { trustedFxRatesForSnapshot } from "../features/networth/aggregateHoldings";
import { applyLang, T } from "../i18n";
import { holdingsFixture } from "../../tests/fixtures/networth-holdings";

let api;
function Harness({ index = 0, privacy = false }) {
  api = useNetWorthConfig();
  const snap = api.cfg.snapshots[0];
  return (
    <table>
      <tbody>
        <AccountDetail
          account={snap.accounts[index]}
          snapIdx={0}
          accountIdx={index}
          config={api}
          fxRates={trustedFxRatesForSnapshot(snap)}
          privacy={privacy}
        />
      </tbody>
    </table>
  );
}
beforeEach(() => {
  localStorage.clear();
  applyLang("en");
  localStorage.setItem("meridian:networth", JSON.stringify(holdingsFixture()));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  applyLang("en");
});

it("presents cash without an empty investment table or target warnings and preserves state", () => {
  render(<Harness />);
  const before = JSON.stringify(api.cfg);
  expect(screen.getByText(T.netWorth.holdings.cashBalance)).toBeInTheDocument();
  expect(screen.queryByText(T.netWorth.holdings.title)).not.toBeInTheDocument();
  expect(screen.queryByText(T.netWorth.holdings.noHoldings)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("group", { name: T.netWorth.accessibility.rebalanceMode })
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: T.netWorth.holdings.edit })).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: T.netWorth.holdings.addInvestment })
  ).not.toBeInTheDocument();
  expect(JSON.stringify(api.cfg)).toBe(before);
});

it("keeps the HOLDINGS Edit and Done workflow without changing account data", () => {
  render(<Harness index={1} />);
  const before = JSON.stringify(api.cfg);
  fireEvent.click(screen.getByRole("button", { name: T.netWorth.holdings.edit }));
  expect(screen.getByText(T.netWorth.holdings.title)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: T.netWorth.holdings.addHolding })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Import IBKR/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: T.netWorth.holdings.done }));
  expect(JSON.stringify(api.cfg)).toBe(before);
  expect(screen.getByRole("button", { name: T.netWorth.holdings.edit })).toBeInTheDocument();
});

it.each(["blur", "Enter", "Escape", "equivalent"])(
  "does not dirty legacy cash when leaving an unchanged inline edit with %s",
  (exit) => {
    const cfg = holdingsFixture();
    delete cfg.snapshots[0].accounts[0].mode;
    delete cfg.snapshots[0].accounts[0].cashKnown;
    localStorage.setItem("meridian:networth", JSON.stringify(cfg));
    render(<Harness />);
    const before = JSON.stringify(api.cfg);
    expect(api.isDirty).toBe(false);
    const control = screen.getByTestId("account-cash-control");
    fireEvent.click(within(control).getByRole("button", { name: /Cash:/ }));
    const input = within(control).getByRole("textbox", { name: /Cash:/ });
    if (exit === "equivalent") fireEvent.change(input, { target: { value: "2400.00" } });
    if (exit === "Escape") fireEvent.change(input, { target: { value: "9999" } });
    if (exit === "blur" || exit === "equivalent") fireEvent.blur(input);
    else fireEvent.keyDown(input, { key: exit });
    expect(JSON.stringify(api.cfg)).toBe(before);
    expect(api.isDirty).toBe(false);
    expect(within(control).queryByRole("textbox")).not.toBeInTheDocument();
  }
);

it("edits cash through the existing canonical amount and currency boundary", () => {
  render(<Harness />);
  const control = screen.getByTestId("account-cash-control");
  fireEvent.doubleClick(within(control).getByRole("button", { name: /Cash:/ }));
  const input = within(control).getByRole("textbox", { name: /Cash:/ });
  fireEvent.change(input, { target: { value: "3600" } });
  fireEvent.blur(input);
  expect(api.cfg.snapshots[0].accounts[0].cash).toBe(3600);
  fireEvent.doubleClick(
    within(control).getByRole("button", { name: T.netWorth.holdings.cashCurrency })
  );
  fireEvent.change(within(control).getByRole("combobox"), { target: { value: "USD" } });
  expect(api.cfg.snapshots[0].accounts[0].cashCurrency).toBe("USD");
  expect(api.cfg.snapshots[0].accounts[0].EUR).toBe(3000);
  expect(api.cfg.snapshots[0].accounts[0].assetClasses[0].target).toBe(0);
});

it("keeps a cash-equivalent holding separate from account cash and retains investment controls", () => {
  render(<Harness index={1} />);
  expect(screen.getByText("DEPOSIT")).toBeInTheDocument();
  expect(
    screen.getByRole("group", { name: T.netWorth.accessibility.rebalanceMode })
  ).toBeInTheDocument();
  expect(screen.getByTestId("account-cash-control")).toBeInTheDocument();
  expect(screen.getByTestId("cash-fx-note")).toHaveTextContent("2.5K EUR");
  expect(within(screen.getByTestId("cash-native-value")).getByText("3.0K")).toBeInTheDocument();
  expect(within(screen.getByTestId("cash-native-value")).getByText("USD")).toBeInTheDocument();
  expect(screen.getByTestId("cash-native-value")).not.toHaveTextContent("$");
  expect(api.cfg.snapshots[0].accounts[1].EUR).toBe(12500);
  expect(api.cfg.snapshots[0].accounts[1].assetClasses[0].holdings[0].currentValue).toBe(12000);
  expect(api.cfg.snapshots[0].accounts[1].cash).toBe(3000);
});

it.each([100, -5])("never hides explicit investment target %s even without holdings", (target) => {
  const cfg = holdingsFixture();
  cfg.snapshots[0].accounts[0].assetClasses[0].target = target;
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
  render(<Harness />);
  expect(screen.getByText(T.netWorth.holdings.title)).toBeInTheDocument();
  expect(api.cfg.snapshots[0].accounts[0].assetClasses[0].target).toBe(target);
});

it("keeps an unfinished zero-valued holding editable", () => {
  const cfg = holdingsFixture();
  cfg.snapshots[0].accounts[0].assetClasses[0].holdings.push({
    id: "blank",
    ticker: "",
    currency: "EUR",
    qty: 0,
    costBasis: 0,
    currentValue: 0,
  });
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
  render(<Harness />);
  expect(screen.getByText(T.netWorth.holdings.title)).toBeInTheDocument();
});

it("supports legacy cash without classes and keeps privacy editors inert", () => {
  const cfg = holdingsFixture();
  delete cfg.snapshots[0].accounts[0].assetClasses;
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
  const { rerender } = render(<Harness />);
  fireEvent.doubleClick(screen.getByRole("button", { name: /Cash:/ }));
  rerender(<Harness privacy />);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: T.netWorth.holdings.cashCurrency })
  ).not.toBeInTheDocument();
  expect(screen.getByTestId("account-cash-control")).toHaveTextContent("•••");
});

it("refreshes the cash-only labels on a live locale change", () => {
  const { rerender } = render(<Harness />);
  applyLang("pt-BR");
  rerender(<Harness />);
  expect(screen.getByText("Saldo em caixa")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Moeda do caixa" })).toBeInTheDocument();
});

it("opens the cash currency directly and commits only a different selection", () => {
  render(<Harness />);
  const before = JSON.stringify(api.cfg);
  const currency = () => screen.getByRole("button", { name: T.netWorth.holdings.cashCurrency });
  fireEvent.doubleClick(currency());
  const select = screen.getByRole("combobox", { name: T.netWorth.holdings.cashCurrency });
  expect(select).toHaveFocus();
  fireEvent.change(select, { target: { value: "EUR" } });
  fireEvent.blur(select);
  expect(JSON.stringify(api.cfg)).toBe(before);
  expect(api.isDirty).toBe(false);
  fireEvent.keyDown(currency(), { key: "Enter" });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "USD" } });
  expect(api.cfg.snapshots[0].accounts[0].cashCurrency).toBe("USD");
  expect(api.cfg.snapshots[0].accounts[0].cash).toBe(2400);
  expect(api.cfg.snapshots[0].accounts[0].EUR).toBe(2000);
  expect(api.isDirty).toBe(true);
});

it("cancels inline currency editing and keeps privacy inert", () => {
  const { rerender } = render(<Harness />);
  const before = JSON.stringify(api.cfg);
  fireEvent.doubleClick(screen.getByRole("button", { name: T.netWorth.holdings.cashCurrency }));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(JSON.stringify(api.cfg)).toBe(before);
  fireEvent.doubleClick(screen.getByRole("button", { name: T.netWorth.holdings.cashCurrency }));
  rerender(<Harness privacy />);
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: T.netWorth.holdings.cashCurrency })
  ).not.toBeInTheDocument();
  expect(JSON.stringify(api.cfg)).toBe(before);
});
