import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cashTargetRebalance, validCashTarget } from "../features/networth/cashTarget";
import AccountDetail from "../features/networth/AccountDetail";
import {
  useNetWorthConfig,
  validateNetWorthWriteConfig,
  requiredFxPairsForSnapshot,
  rebaseNetWorthDraft,
} from "../features/networth/useNetWorthConfig";
import { trustedFxRatesForSnapshot } from "../features/networth/aggregateHoldings";
import { holdingsFixture } from "../../tests/fixtures/networth-holdings";
import { mergeNetWorth } from "../features/networth/persistedMerge";
import { applyLang } from "../i18n";
import { validateHoldingTargets } from "../features/networth/rebalance";

const classes = [{ id: "deposit", value: 160, target: 100 }];
const plan = (patch = {}) =>
  cashTargetRebalance({
    classes,
    cash: 8,
    total: 168,
    reserve: 20,
    targetMode: "cash",
    mode: "full",
    ...patch,
  });
it("keeps the actual cash shortfall independent of hypothetical sales and conserves the net transfer", () => {
  expect(plan()).toMatchObject({
    ok: true,
    cashDelta: 12,
    totalTarget: 120,
    netTransfer: -48,
    classActions: [{ id: "deposit", amount: -60 }],
  });
});
it("protects the reserve in Invest only and never sells to replenish it", () => {
  expect(
    plan({ mode: "invest", classes: [{ id: "deposit", value: 60, target: 100 }], total: 68 })
      .classActions[0].amount
  ).toBe(0);
  expect(
    plan({
      mode: "invest",
      classes: [{ id: "deposit", value: 60, target: 100 }],
      cash: 30,
      total: 90,
    }).classActions[0].amount
  ).toBe(10);
});
it("reports external funding when absolute investment targets exceed current wealth", () => {
  expect(plan({ classes: [{ id: "deposit", value: 60, target: 100 }], total: 68 })).toMatchObject({
    netTransfer: 52,
    cashDelta: 12,
  });
});
it("splits only the post-reserve investment pool in percentage mode", () => {
  expect(plan({ targetMode: "pct" })).toMatchObject({
    totalTarget: 168,
    netTransfer: 0,
    classActions: [{ id: "deposit", amount: -12 }],
  });
  expect(plan({ targetMode: "pct", reserve: 200 })).toMatchObject({
    ok: false,
    reason: "allocation",
  });
});
it.each([null, NaN, Infinity])("fails closed on unavailable cash or reserve %s", (value) => {
  expect(plan({ cash: value }).ok).toBe(false);
  expect(plan({ reserve: value }).ok).toBe(false);
});
it("rejects invalid distributions and arithmetic overflow", () => {
  expect(plan({ targetMode: "pct", classes: [{ id: "a", value: 160, target: 70 }] })).toMatchObject(
    { ok: false, reason: "targets" }
  );
  expect(
    plan({
      classes: [{ id: "a", value: -Number.MAX_VALUE, target: Number.MAX_VALUE }],
      cash: 0,
      total: -Number.MAX_VALUE,
      reserve: 0,
    }).ok
  ).toBe(false);
});
it.each([undefined, null, { amount: 0, currency: "EUR" }])(
  "supports absent, disabled and explicit zero targets",
  (value) => expect(validCashTarget(value)).toBe(true)
);
it.each([
  false,
  [],
  0,
  {},
  { amount: -1, currency: "EUR" },
  { amount: "10", currency: "EUR" },
  { amount: 10, currency: "eur" },
  { amount: Infinity, currency: "EUR" },
])("rejects malformed target %j", (value) => expect(validCashTarget(value)).toBe(false));

let api;
function Harness({ privacy = false }) {
  api = useNetWorthConfig();
  const snap = api.cfg.snapshots[0];
  return (
    <table>
      <tbody>
        <AccountDetail
          account={snap.accounts[0]}
          snapIdx={0}
          accountIdx={0}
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
  localStorage.setItem("meridian:networth", JSON.stringify(holdingsFixture()));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  applyLang("en");
});

function hierarchyConfig(targetMode = "cash") {
  const config = holdingsFixture();
  const account = config.snapshots[0].accounts[1];
  config.snapshots[0].accounts = [account];
  account.cash = 4000.5;
  account.cashCurrency = "EUR";
  account.cashTarget = { amount: 10000, currency: "EUR" };
  account.targetMode = targetMode;
  account.rebalanceMode = "full";
  account.assetClasses[0].target = targetMode === "cash" ? 100000 : 100;
  account.assetClasses[0].holdings = [1, 2].map((index) => ({
    id: `reserve-${index}`,
    ticker: `Reserve deposit ${index}`,
    currency: "EUR",
    qty: 1,
    costBasis: 70000,
    currentValue: 75000,
    target: targetMode === "cash" ? 45000 : 45,
  }));
  return config;
}

it.each(["Enter", " ", "doubleClick"])(
  "opens target currency directly with %s without dirtying the draft",
  (key) => {
    const config = hierarchyConfig();
    localStorage.setItem("meridian:networth", JSON.stringify(config));
    render(<Harness />);
    const currency = screen.getByRole("button", { name: "Cash target currency" });
    if (key === "doubleClick") fireEvent.doubleClick(currency);
    else fireEvent.keyDown(currency, { key });
    const select = screen.getByRole("combobox", { name: "Cash target currency" });
    expect(select).toHaveFocus();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: "EUR" } });
    fireEvent.keyDown(select, { key: "Escape" });
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(api.isDirty).toBe(false);
  }
);

it("changes only the target denomination and resets without reinterpreting balances", () => {
  const config = hierarchyConfig();
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  render(<Harness />);
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash target currency" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Cash target currency" }), {
    target: { value: "USD" },
  });
  expect(api.cfg.snapshots[0].accounts[0]).toMatchObject({
    cash: 4000.5,
    cashCurrency: "EUR",
    cashTarget: { amount: 10000, currency: "USD" },
  });
  expect(api.isDirty).toBe(true);
  act(() => api.resetDraft());
  expect(api.cfg.snapshots[0].accounts[0].cashTarget).toEqual({ amount: 10000, currency: "EUR" });
  expect(api.isDirty).toBe(false);
});

it("identifies a parent mismatch and repairs only that parent after an explicit action", () => {
  const config = hierarchyConfig();
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  render(<Harness />);
  expect(screen.getByTestId("holding-target-warning-deposit-class")).toHaveTextContent(
    "Difference: €10,000.00"
  );
  expect(screen.queryByTestId("cash-target-net-transfer")).not.toBeInTheDocument();
  expect(screen.getByTestId("cash-target-gap")).toHaveTextContent("To add: €5,999.50");
  expect(api.isDirty).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Use €90,000.00 for group" }));
  expect(screen.queryByTestId("holding-target-warning-deposit-class")).not.toBeInTheDocument();
  expect(screen.getByText("Total target: €100.0K")).toBeInTheDocument();
  expect(screen.getByTestId("cash-target-net-transfer")).toHaveTextContent("transfer out €54.0K");
  expect(api.cfg.snapshots[0].accounts[0].assetClasses[0].holdings).toEqual(
    config.snapshots[0].accounts[0].assetClasses[0].holdings
  );
  expect(api.cfg.snapshots[0].accounts[0].cashTarget).toEqual({ amount: 10000, currency: "EUR" });
});

it("percentage children cannot inherit a parent's valid success status", () => {
  const config = hierarchyConfig("pct");
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  render(<Harness />);
  expect(screen.getByTestId("holding-target-warning-deposit-class")).toHaveTextContent("90%");
  expect(screen.getByTestId("holding-target-warning-deposit-class")).toHaveTextContent("100%");
  expect(screen.queryByText(/100% ✓/)).not.toBeInTheDocument();
  expect(screen.queryByTestId("cash-target-net-transfer")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Use .* for group/ })).not.toBeInTheDocument();
});

it("privacy conceals mismatch amounts and disables target repair and currency editing", () => {
  localStorage.setItem("meridian:networth", JSON.stringify(hierarchyConfig()));
  render(<Harness privacy />);
  expect(screen.getByTestId("holding-target-warning-deposit-class")).not.toHaveTextContent(
    /90,000|100,000|10,000/
  );
  expect(screen.queryByRole("button", { name: "Cash target currency" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Use .* for group/ })).not.toBeInTheDocument();
});

it("explains a zero-parent percentage conversion without invalidating zero cash targets", () => {
  const config = hierarchyConfig();
  const account = config.snapshots[0].accounts[0];
  account.assetClasses[0].target = 0;
  account.assetClasses[0].holdings.forEach((holding) => {
    holding.target = 0;
  });
  account.assetClasses.push({
    id: "positive-class",
    name: "Positive allocation",
    target: 90000,
    holdings: [
      {
        id: "positive-holding",
        ticker: "Allocation",
        qty: 1,
        currency: "EUR",
        costBasis: 0,
        currentValue: 0,
        target: 90000,
      },
    ],
  });
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  render(<Harness />);
  expect(screen.getByTestId("target-mode-notice")).toHaveTextContent(
    "Zero amount targets remain valid in amount mode."
  );
  expect(screen.queryByTestId("holding-target-warning-deposit-class")).not.toBeInTheDocument();
  expect(screen.getByTestId("cash-target-net-transfer")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "%", exact: true })).toBeDisabled();
});

it("rejects a stale correction after a child edit in the same React batch", () => {
  const config = hierarchyConfig();
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  const { result } = renderHook(() => useNetWorthConfig());
  act(() => {
    result.current.updateHolding(0, 0, "deposit-class", "reserve-1", { target: 46000 });
    result.current.alignAssetClassTargetToHoldings(
      "layout-snapshot",
      "mixed",
      "deposit-class",
      100000,
      90000
    );
  });
  expect(result.current.cfg.snapshots[0].accounts[0].assetClasses[0].target).toBe(100000);
  expect(result.current.cfg.snapshots[0].accounts[0].assetClasses[0].holdings[0].target).toBe(
    46000
  );
});

it.each([
  ["cash", 90000, [45000, 45000], true],
  ["cash", 90000.005, [45000, 45000], true],
  ["cash", 90000.02, [45000, 45000], false],
  ["cash", 0, [0, 0], true],
  ["cash", 0, [undefined], true],
  ["cash", 0, [-1, 1], false],
  ["cash", 100, [NaN, 100], false],
  ["cash", Number.MAX_VALUE, [Number.MAX_VALUE, Number.MAX_VALUE], false],
  ["pct", 100, [50, 50], true],
  ["pct", 100, [45, 45], false],
  ["pct", 0, [50, 50], true],
  ["pct", 100, [], true],
  ["pct", 15, [0], true],
  ["pct", 30, [undefined, null, 0], true],
  ["cash", 90000, [undefined, 0], true],
  ["pct", 100, [NaN, 0], false],
  ["pct", 100, [-1, 1], false],
  ["pct", 100, ["0"], false],
  ["pct", 100, [0, 45], false],
])(
  "validates each populated child level: %s parent %s children %j",
  (mode, target, targets, valid) => {
    expect(
      validateHoldingTargets(
        { target, holdings: targets.map((value) => ({ target: value })) },
        mode
      ).valid
    ).toBe(valid);
  }
);

it.each([
  ["en", 4000.5, "To add: €5,999.50"],
  ["en", 4000, "To add: €6,000.00"],
  ["en", 9999.99, "To add: €0.01"],
  ["en", 15999.5, "Above target: €5,999.50"],
  ["pt-BR", 4000.5, "A adicionar: € 5.999,50"],
])("shows the cash gap to the cent in %s for cash %s", (lang, cash, expected) => {
  const config = holdingsFixture();
  config.snapshots[0].accounts[0].cash = cash;
  config.snapshots[0].accounts[0].cashTarget = { amount: 10000, currency: "EUR" };
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  applyLang(lang);
  render(<Harness />);
  expect(screen.getByTestId("cash-target-gap")).toHaveTextContent(expected);
  expect(api.cfg.snapshots[0].accounts[0].cash).toBe(cash);
  expect(api.isDirty).toBe(false);
});

it("is off for legacy accounts; toggles and edits only the draft, without dirtying unchanged blur", () => {
  render(<Harness />);
  const saved = localStorage.getItem("meridian:networth");
  expect(screen.queryByTestId("cash-target-control")).not.toBeInTheDocument();
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash balance settings" }));
  expect(screen.getByRole("checkbox", { name: "Cash target" })).not.toBeChecked();
  expect(api.isDirty).toBe(false);
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  expect(api.cfg.snapshots[0].accounts[0].cashTarget).toEqual({ amount: 2400, currency: "EUR" });
  const before = JSON.stringify(api.cfg);
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash target amount" }));
  fireEvent.blur(screen.getByRole("textbox", { name: "Cash target amount" }));
  expect(JSON.stringify(api.cfg)).toBe(before);
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash target amount" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Cash target amount" }), {
    target: { value: "3000" },
  });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Cash target amount" }), { key: "Enter" });
  expect(screen.getByTestId("cash-target-gap")).toHaveTextContent("To add");
  expect(api.cfg.snapshots[0].accounts[0].cashTarget.amount).toBe(3000);
  expect(localStorage.getItem("meridian:networth")).toBe(saved);
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash balance settings" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  expect(api.cfg.snapshots[0].accounts[0].cashTarget).toBeUndefined();
  expect(api.isDirty).toBe(false);
});
it("preserves the target denomination when actual cash currency changes", () => {
  render(<Harness />);
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash balance settings" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  act(() => api.updateAccountCash(0, 0, 2400, "USD"));
  expect(api.cfg.snapshots[0].accounts[0].cashTarget.currency).toBe("EUR");
  expect(screen.getByTestId("cash-target-gap")).toHaveTextContent("400");
});

it.each([undefined, null])(
  "returns to a clean draft after enabling and disabling legacy target %s",
  (target) => {
    const config = holdingsFixture();
    if (target !== undefined) config.snapshots[0].accounts[0].cashTarget = target;
    localStorage.setItem("meridian:networth", JSON.stringify(config));
    const { result } = renderHook(() => useNetWorthConfig());
    const before = JSON.stringify(result.current.cfg);
    act(() =>
      result.current.updateAccount(0, 0, { cashTarget: { amount: 2400, currency: "EUR" } })
    );
    expect(result.current.isDirty).toBe(true);
    act(() => result.current.updateAccount(0, 0, { cashTarget: null }));
    expect(result.current.isDirty).toBe(false);
    expect(JSON.stringify(result.current.cfg)).toBe(before);
    expect(result.current.dirtyMap.accounts).toEqual({});
  }
);

it("compares configured target values rather than object identity in dirty highlights", () => {
  const config = holdingsFixture();
  config.snapshots[0].accounts[0].cashTarget = { currency: "EUR", amount: 0 };
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  const { result } = renderHook(() => useNetWorthConfig());
  const before = JSON.stringify(result.current.cfg);
  expect(result.current.isDirty).toBe(false);
  expect(result.current.dirtyMap.accounts).toEqual({});
  act(() => result.current.updateAccount(0, 0, { cashTarget: { amount: 3000, currency: "EUR" } }));
  expect(result.current.dirtyMap.accounts["cash-only"]).toBe(true);
  act(() => result.current.updateAccount(0, 0, { cashTarget: { amount: 0, currency: "EUR" } }));
  expect(result.current.isDirty).toBe(false);
  expect(result.current.dirtyMap.accounts).toEqual({});
  expect(JSON.stringify(result.current.cfg)).toBe(before);
});

it.each([
  { amount: 0, currency: "EUR" },
  { amount: 3600, currency: "USD" },
])("restores the configured target, not the current balance, after off/on %j", (target) => {
  const config = holdingsFixture();
  config.snapshots[0].accounts[0].cashTarget = target;
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  render(<Harness />);
  const before = JSON.stringify(api.cfg);
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash balance settings" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  expect(api.isDirty).toBe(true);
  expect(api.cfg.snapshots[0].accounts[0].cashTarget).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  expect(api.isDirty).toBe(false);
  expect(JSON.stringify(api.cfg)).toBe(before);
  expect(api.dirtyMap.accounts).toEqual({});
});

it("keeps unrelated edits dirty and does not author a target deletion over a peer update", () => {
  const { result } = renderHook(() => useNetWorthConfig());
  const baseline = globalThis.structuredClone(result.current.cfg);
  act(() => result.current.updateAccount(0, 0, { name: "Edited synthetic account" }));
  act(() => result.current.updateAccount(0, 0, { cashTarget: { amount: 2400, currency: "EUR" } }));
  act(() => result.current.updateAccount(0, 0, { cashTarget: null }));
  expect(result.current.isDirty).toBe(true);
  expect(result.current.cfg.snapshots[0].accounts[0].name).toBe("Edited synthetic account");
  const peer = globalThis.structuredClone(baseline);
  peer.snapshots[0].accounts[0].cashTarget = { amount: 5000, currency: "USD" };
  const rebased = rebaseNetWorthDraft(baseline, result.current.cfg, peer);
  expect(rebased.conflicts).toEqual([]);
  expect(rebased.value.snapshots[0].accounts[0]).toMatchObject({
    name: "Edited synthetic account",
    cashTarget: { amount: 5000, currency: "USD" },
  });
});

it("persists an explicit disable of a saved target, then treats a subsequent on/off as clean", () => {
  const config = holdingsFixture();
  config.snapshots[0].accounts[0].cashTarget = { amount: 0, currency: "EUR" };
  localStorage.setItem("meridian:networth", JSON.stringify(config));
  const { result } = renderHook(() => useNetWorthConfig());
  act(() => result.current.updateAccount(0, 0, { cashTarget: null }));
  expect(result.current.isDirty).toBe(true);
  act(() => result.current.saveDraft());
  expect(result.current.isDirty).toBe(false);
  expect(
    JSON.parse(localStorage.getItem("meridian:networth")).snapshots[0].accounts[0].cashTarget
  ).toBeNull();
  act(() => result.current.updateAccount(0, 0, { cashTarget: { amount: 2400, currency: "EUR" } }));
  act(() => result.current.updateAccount(0, 0, { cashTarget: null }));
  expect(result.current.isDirty).toBe(false);
  expect(result.current.cfg.snapshots[0].accounts[0].cashTarget).toBeNull();
});

it("reset revokes the remembered target and closes cash settings", () => {
  render(<Harness />);
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash balance settings" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  act(() => api.updateAccount(0, 0, { cashTarget: { amount: 7000, currency: "USD" } }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  act(() => api.resetDraft());
  expect(screen.queryByTestId("cash-target-control")).not.toBeInTheDocument();
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash balance settings" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cash target" }));
  expect(api.cfg.snapshots[0].accounts[0].cashTarget).toEqual({ amount: 2400, currency: "EUR" });
});
it("validates the new field at hydration/write boundaries and requests its FX", () => {
  const cfg = holdingsFixture();
  cfg.snapshots[0].accounts[0].cashTarget = { amount: 30, currency: "GBP" };
  expect(validateNetWorthWriteConfig(cfg)).toBe(true);
  expect(requiredFxPairsForSnapshot(cfg, cfg.snapshots[0])).toContainEqual({
    base: "EUR",
    target: "GBP",
  });
  cfg.snapshots[0].accounts[0].cashTarget.amount = "30";
  expect(validateNetWorthWriteConfig(cfg)).toBe(false);
});
it("rejects malformed runtime target edits without changing the draft", () => {
  const { result } = renderHook(() => useNetWorthConfig());
  const before = JSON.stringify(result.current.cfg);
  act(() => result.current.updateAccount(0, 0, { cashTarget: { amount: -1, currency: "EUR" } }));
  expect(JSON.stringify(result.current.cfg)).toBe(before);
});
it("does not reveal or allow editing the target under privacy", () => {
  const cfg = holdingsFixture();
  cfg.snapshots[0].accounts[0].cashTarget = { amount: 9876, currency: "EUR" };
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
  render(<Harness privacy />);
  expect(screen.queryByRole("checkbox", { name: "Cash target" })).not.toBeInTheDocument();
  expect(
    within(screen.getByTestId("account-cash-control")).queryByText(/9876|9[,.]9K/)
  ).not.toBeInTheDocument();
});

function mixedFixture() {
  const cfg = holdingsFixture();
  const account = cfg.snapshots[0].accounts[1];
  cfg.snapshots[0].accounts = [account];
  account.targetMode = "cash";
  account.rebalanceMode = "full";
  account.cashTarget = { amount: 3000, currency: "EUR" };
  account.assetClasses[0].target = 8000;
  account.assetClasses[0].holdings[0].target = 8000;
  return cfg;
}

it("shows a cash top-up independently of investment sales and a net account withdrawal", () => {
  localStorage.setItem("meridian:networth", JSON.stringify(mixedFixture()));
  render(<Harness />);
  expect(screen.getByTestId("cash-target-gap")).toHaveTextContent("To add: €500");
  expect(screen.getByTestId("cash-target-net-transfer")).toHaveTextContent("transfer out €1.5K");
  expect(screen.getByText("DEPOSIT").closest("tr")).toHaveTextContent("-€2.0K");
  expect(screen.queryByText(/Rebalance unavailable/)).not.toBeInTheDocument();
});

it("switches amount targets to percentages against their own subtotal, then to the post-reserve pool", () => {
  localStorage.setItem("meridian:networth", JSON.stringify(mixedFixture()));
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "%", exact: true }));
  expect(api.cfg.snapshots[0].accounts[0]).toMatchObject({
    targetMode: "pct",
    assetClasses: [{ target: 100, holdings: [{ target: 100 }] }],
  });
  expect(screen.getByTestId("cash-target-net-transfer")).toHaveTextContent("no net transfer");
  expect(screen.getByText("DEPOSIT").closest("tr")).toHaveTextContent("-€500");
  fireEvent.click(screen.getByRole("button", { name: "€", exact: true }));
  expect(api.cfg.snapshots[0].accounts[0].assetClasses[0].target).toBe(9500);
  expect(api.cfg.snapshots[0].accounts[0].cashTarget).toEqual({ amount: 3000, currency: "EUR" });
});

it("does not invent a cash shortfall when target FX is unavailable", () => {
  const cfg = mixedFixture();
  cfg.snapshots[0].accounts[0].cashTarget.currency = "GBP";
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
  render(<Harness />);
  expect(screen.getByTestId("cash-target-gap")).toHaveTextContent("unavailable");
  expect(screen.queryByTestId("cash-target-net-transfer")).not.toBeInTheDocument();
  expect(screen.getByText("DEPOSIT").closest("tr")).not.toHaveTextContent("-€2.0K");
});

it("does not treat an absent cash balance as proven zero", () => {
  const cfg = mixedFixture();
  delete cfg.snapshots[0].accounts[0].cash;
  delete cfg.snapshots[0].accounts[0].cashKnown;
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
  render(<Harness />);
  expect(screen.getByTestId("cash-target-gap")).toHaveTextContent("unavailable");
  expect(screen.queryByTestId("cash-target-net-transfer")).not.toBeInTheDocument();
});

it("preserves targets through JSON round trips, snapshot duplication and reset without changing valuation", async () => {
  const { result } = renderHook(() => useNetWorthConfig());
  const before = result.current.cfg.snapshots[0].totals;
  act(() => result.current.updateAccount(0, 0, { cashTarget: { amount: 3000, currency: "EUR" } }));
  expect(result.current.cfg.snapshots[0].totals).toEqual(before);
  let exportedBlob;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    exportedBlob = blob;
    return "blob:synthetic-export";
  });
  vi.spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  result.current.exportJSON();
  const exported = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(exportedBlob);
  });
  act(() => result.current.resetDraft());
  expect(result.current.cfg.snapshots[0].accounts[0].cashTarget).toBeUndefined();
  act(() => result.current.importJSON(exported));
  expect(result.current.cfg.snapshots[0].accounts[0].cashTarget).toEqual({
    amount: 3000,
    currency: "EUR",
  });
  await act(async () => result.current.duplicateSnapshot("28/02/2026"));
  expect(result.current.cfg.snapshots[1].accounts[0].cashTarget).toEqual({
    amount: 3000,
    currency: "EUR",
  });
});

it("rejects a negative local target and Escape leaves the existing amount untouched", () => {
  localStorage.setItem("meridian:networth", JSON.stringify(mixedFixture()));
  render(<Harness />);
  fireEvent.doubleClick(screen.getByRole("button", { name: "Cash target amount" }));
  const input = screen.getByRole("textbox", { name: "Cash target amount" });
  fireEvent.change(input, { target: { value: "-10" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(api.cfg.snapshots[0].accounts[0].cashTarget.amount).toBe(3000);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(api.isDirty).toBe(false);
});

it.each([null, { amount: 500, currency: "USD" }])(
  "merges the currency-bound target atomically, including disable %j",
  (target) => {
    const older = holdingsFixture();
    const newer = holdingsFixture();
    older.snapshots[0].accounts[0].cashTarget = { amount: 3000, currency: "EUR" };
    newer.snapshots[0].accounts[0].cashTarget = target;
    for (const [cfg, stamp] of [
      [older, "nwts:10"],
      [newer, "nwts:20"],
    ]) {
      cfg._mergeMeta = {
        entityFields: { "snapshot:layout-snapshot/account:cash-only": { cashTarget: stamp } },
      };
    }
    for (const merged of [mergeNetWorth(older, newer), mergeNetWorth(newer, older)]) {
      expect(merged.snapshots[0].accounts[0].cashTarget).toEqual(target);
    }
  }
);
