import { describe, it, expect } from "vitest";
import {
  convertTargetModeTargets,
  computeImbalance,
  computeImbalanceCash,
  fullRebalance,
  holdingDrift,
  holdingRebalance,
  holdingRebalanceCash,
  investOnly,
  fullRebalanceCash,
  validateCashTargets,
  validatePercentageExecution,
  validatePercentageTargets,
} from "../features/networth/rebalance";

describe("investOnly", () => {
  const classes = [
    { id: "a", target: 50, value: 4000 },
    { id: "b", target: 30, value: 3000 },
    { id: "c", target: 20, value: 3000 },
  ];

  it("returns zero amounts when cash is 0", () => {
    const result = investOnly(classes, 0);
    expect(result.every((r) => r.amount === 0)).toBe(true);
  });

  it("only allocates to underweight classes", () => {
    const result = investOnly(classes, 2000);
    const aAction = result.find((r) => r.id === "a");
    const cAction = result.find((r) => r.id === "c");
    expect(aAction.amount).toBeGreaterThan(0);
    expect(cAction.amount).toBeLessThanOrEqual(0.01);
  });

  it("amounts sum to cash", () => {
    const cash = 5000;
    const result = investOnly(classes, cash);
    const total = result.reduce((s, r) => s + r.amount, 0);
    expect(total).toBeCloseTo(cash, 2);
  });

  it("handles single class", () => {
    const single = [{ id: "x", target: 100, value: 1000 }];
    const result = investOnly(single, 500);
    expect(result[0].amount).toBeCloseTo(500, 2);
  });
});

describe("fullRebalance", () => {
  const classes = [
    { id: "a", target: 60, value: 5000 },
    { id: "b", target: 40, value: 5000 },
  ];

  it("actions sum to cash (net zero when cash=0)", () => {
    const result = fullRebalance(classes, 0);
    const net = result.reduce((s, r) => s + r.amount, 0);
    expect(net).toBeCloseTo(0, 2);
  });

  it("overweight class gets negative action (sell)", () => {
    const result = fullRebalance(classes, 0);
    const aAction = result.find((r) => r.id === "a");
    const bAction = result.find((r) => r.id === "b");
    expect(aAction.amount).toBeCloseTo(1000, 2);
    expect(bAction.amount).toBeCloseTo(-1000, 2);
  });

  it("includes cash in total for rebalance", () => {
    const result = fullRebalance(classes, 2000);
    const aAction = result.find((r) => r.id === "a");
    const bAction = result.find((r) => r.id === "b");
    expect(aAction.amount).toBeCloseTo(2200, 2);
    expect(bAction.amount).toBeCloseTo(-200, 2);
  });
});

describe("computeImbalance", () => {
  it("returns 0 when perfectly balanced", () => {
    const classes = [
      { target: 60, value: 6000 },
      { target: 40, value: 4000 },
    ];
    expect(computeImbalance(classes)).toBeCloseTo(0, 2);
  });

  it("returns positive value when imbalanced", () => {
    const classes = [
      { target: 50, value: 7000 },
      { target: 50, value: 3000 },
    ];
    expect(computeImbalance(classes)).toBeCloseTo(20, 2);
  });

  it("returns unavailable with zero total value", () => {
    const classes = [
      { target: 50, value: 0 },
      { target: 50, value: 0 },
    ];
    expect(computeImbalance(classes)).toBeNull();
  });
});

describe("computeImbalanceCash", () => {
  it("fails closed when any class value is unavailable", () => {
    expect(
      computeImbalanceCash([
        { target: 50, value: 100 },
        { target: 50, value: null },
      ])
    ).toBeNull();
  });

  it("fails closed when a signed book has no positive normalization base", () => {
    expect(
      computeImbalanceCash([
        { target: 75, value: 100 },
        { target: 25, value: -100 },
      ])
    ).toBeNull();
    expect(
      computeImbalanceCash([
        { target: 50, value: 50 },
        { target: 50, value: -100 },
      ])
    ).toBeNull();
  });

  it("retains a nonnegative percentage for a positive-net book", () => {
    expect(
      computeImbalanceCash([
        { target: 60, value: 80 },
        { target: 40, value: 20 },
      ])
    ).toBe(20);
  });
});

describe("percentage execution denominator", () => {
  it("distinguishes all-zero, offsetting, and net-negative books", () => {
    expect(
      validatePercentageExecution([
        { id: "a", target: 50, value: 0 },
        { id: "b", target: 50, value: 0 },
      ])
    ).toMatchObject({ valid: false, reason: "zero_total", total: 0, gross: 0 });
    expect(
      validatePercentageExecution([
        { id: "a", target: 50, value: 50 },
        { id: "b", target: 50, value: -50 },
      ])
    ).toMatchObject({ valid: false, reason: "non_positive_net", total: 0, gross: 100 });
    expect(
      validatePercentageExecution([
        { id: "a", target: 50, value: 50 },
        { id: "b", target: 50, value: -100 },
      ])
    ).toMatchObject({ valid: false, reason: "non_positive_net", total: -50, gross: 150 });
    expect(validatePercentageExecution([{ id: "a", target: 100, value: null }])).toMatchObject({
      valid: false,
      reason: "non_finite_value",
    });
  });

  it("refuses percentage actions for non-positive post-cash totals", () => {
    const negative = [
      { id: "a", target: 50, value: 50 },
      { id: "b", target: 50, value: -100 },
    ];
    const offsetting = [
      { id: "a", target: 50, value: 50 },
      { id: "b", target: 50, value: -50 },
    ];

    expect(() => fullRebalance(negative, 0)).toThrow(RangeError);
    expect(() => investOnly(negative, 0)).toThrow(RangeError);
    expect(() => fullRebalance(offsetting, 0)).toThrow(RangeError);
    expect(computeImbalance(negative)).toBeNull();
    expect(computeImbalance(offsetting)).toBeNull();
  });

  it("keeps positive percentage advice and zero-target class liquidation valid", () => {
    expect(
      validatePercentageExecution(
        [
          { id: "a", target: 50, value: 50 },
          { id: "b", target: 50, value: -100 },
        ],
        50
      )
    ).toMatchObject({ valid: true, total: 50 });
    expect(
      holdingRebalance(
        [
          { id: "a", target: 50, value: 150 },
          { id: "b", target: 50, value: 50 },
        ],
        -200,
        "full"
      )
    ).toEqual([
      { id: "a", amount: -150 },
      { id: "b", amount: -50 },
    ]);
  });
});

describe("invalid target boundaries", () => {
  const invalidTargets = [
    { id: "a", target: 80, value: 800 },
    { id: "b", target: 80, value: 200 },
  ];

  it("reports a non-conserving percentage target set as unavailable", () => {
    expect(validatePercentageTargets(invalidTargets)).toMatchObject({
      valid: false,
      reason: "target_sum",
      sum: 160,
    });
    expect(computeImbalance(invalidTargets)).toBeNull();
    expect(holdingDrift(invalidTargets)).toEqual([
      { actual: null, drift: null },
      { actual: null, drift: null },
    ]);
  });

  it("refuses to emit executable trades from invalid percentage targets", () => {
    expect(() => investOnly(invalidTargets, 100)).toThrow(RangeError);
    expect(() => fullRebalance(invalidTargets, 100)).toThrow(RangeError);
    expect(() => holdingRebalance(invalidTargets, 100)).toThrow(RangeError);
  });

  it("refuses an unknown holding execution mode", () => {
    const targets = [
      { id: "a", target: 50, value: 50 },
      { id: "b", target: 50, value: 50 },
    ];
    expect(() => holdingRebalance(targets, 0, "other")).toThrow(RangeError);
    expect(() => holdingRebalanceCash(targets, 0, 100, "other")).toThrow(RangeError);
  });

  it("refuses non-conserving absolute targets at class and holding boundaries", () => {
    const cashTargets = [
      { id: "a", target: 80, value: 50 },
      { id: "b", target: 80, value: 50 },
    ];
    expect(validateCashTargets(cashTargets, 100)).toMatchObject({
      valid: false,
      reason: "target_sum",
    });
    expect(() => fullRebalanceCash(cashTargets, 100)).toThrow(RangeError);
    expect(() => holdingRebalanceCash(cashTargets, 60, 100)).toThrow(RangeError);
  });

  it("keeps unrepresentable cash actions strict at the pure calculation boundary", () => {
    const overflowing = [
      { id: "a", target: 1e308, value: -1e308 },
      { id: "b", target: 0, value: 1e308 },
    ];
    expect(validateCashTargets(overflowing, 1e308)).toMatchObject({ valid: true });
    expect(() => fullRebalanceCash(overflowing, 1e308)).toThrow("financial arithmetic overflow");
    expect(() => holdingRebalanceCash(overflowing, 1e308, 1e308, "full")).toThrow(
      "financial arithmetic overflow"
    );
  });
});

describe("holding-level execution modes", () => {
  const percentageHoldings = (first, second) => [
    { id: "a", target: 50, value: first },
    { id: "b", target: 50, value: second },
  ];

  it.each([
    ["balanced parent", 150, 50, 0, [-50, 50]],
    ["net-buy parent", 150, 0, 50, [-50, 100]],
    ["net-sell parent", 180, 120, -100, [-80, -20]],
  ])(
    "reaches exact percentage child targets for a %s",
    (_label, first, second, action, expected) => {
      const trades = holdingRebalance(percentageHoldings(first, second), action, "full");
      expect(trades.map((row) => row.amount)).toEqual(expected);
      expect(trades.reduce((sum, row) => sum + row.amount, 0)).toBe(action);
      const finalTotal = first + second + action;
      expect(first + trades[0].amount).toBe(finalTotal / 2);
      expect(second + trades[1].amount).toBe(finalTotal / 2);
    }
  );

  it.each([
    ["balanced parent", 150, 50, 0, [-50, 50]],
    ["net-buy parent", 150, 0, 50, [-50, 100]],
    ["net-sell parent", 180, 120, -100, [-80, -20]],
  ])("reaches exact cash child targets for a %s", (_label, first, second, action, expected) => {
    const finalTotal = first + second + action;
    const holdings = [
      { id: "a", target: finalTotal / 2, value: first },
      { id: "b", target: finalTotal / 2, value: second },
    ];
    const trades = holdingRebalanceCash(holdings, action, finalTotal, "full");
    expect(trades.map((row) => row.amount)).toEqual(expected);
    expect(trades.reduce((sum, row) => sum + row.amount, 0)).toBe(action);
    expect(first + trades[0].amount).toBe(holdings[0].target);
    expect(second + trades[1].amount).toBe(holdings[1].target);
  });

  it("keeps invest-only child trades sell-free", () => {
    expect(holdingRebalance(percentageHoldings(150, 0), 50, "invest")).toEqual([
      { id: "a", amount: 0 },
      { id: "b", amount: 50 },
    ]);
    expect(
      holdingRebalanceCash(
        [
          { id: "a", target: 100, value: 150 },
          { id: "b", target: 100, value: 0 },
        ],
        50,
        200,
        "invest"
      )
    ).toEqual([
      { id: "a", amount: 0 },
      { id: "b", amount: 50 },
    ]);
  });
});

describe("target-mode conversion", () => {
  const percentageClasses = [
    {
      id: "stocks",
      target: 60,
      holdings: [
        { id: "stock-a", target: 50 },
        { id: "stock-b", target: 50 },
      ],
    },
    {
      id: "bonds",
      target: 40,
      holdings: [
        { id: "bond-a", target: 25 },
        { id: "bond-b", target: 75 },
      ],
    },
  ];

  it("preserves nested conservation independently of current class values", () => {
    const cash = convertTargetModeTargets(percentageClasses, "pct", "cash", 1000);

    expect(cash.ok).toBe(true);
    expect(cash.classes.map((row) => row.target)).toEqual([600, 400]);
    expect(cash.classes[0].holdings.map((row) => row.target)).toEqual([300, 300]);
    expect(cash.classes[1].holdings.map((row) => row.target)).toEqual([100, 300]);
  });

  it("round-trips conserving cash targets back to the same percentages", () => {
    const cash = convertTargetModeTargets(percentageClasses, "pct", "cash", 1000);
    const percentages = convertTargetModeTargets(cash.classes, "cash", "pct", 1000);

    expect(percentages.ok).toBe(true);
    expect(percentages.classes).toEqual(percentageClasses);
  });

  it("assigns floating-point residue without losing portfolio value", () => {
    const thirds = [
      { id: "a", target: 33.33, holdings: [] },
      { id: "b", target: 33.33, holdings: [] },
      { id: "c", target: 33.34, holdings: [] },
    ];

    const converted = convertTargetModeTargets(thirds, "pct", "cash", 100.25);

    expect(converted.ok).toBe(true);
    expect(converted.classes.reduce((sum, row) => sum + row.target, 0)).toBe(100.25);
    expect(validateCashTargets(converted.classes, 100.25).valid).toBe(true);
  });

  it("rejects a source hierarchy that is already non-conserving", () => {
    const invalid = JSON.parse(JSON.stringify(percentageClasses));
    invalid[0].holdings[1].target = 40;

    expect(convertTargetModeTargets(invalid, "pct", "cash", 1000)).toEqual({
      ok: false,
      reason: "target_sum",
    });
  });

  it("rejects reverse conversion for a zero cash parent with holdings", () => {
    const cash = [
      {
        id: "zero",
        target: 0,
        holdings: [
          { id: "a", target: 0 },
          { id: "b", target: 0 },
        ],
      },
      { id: "other", target: 100, holdings: [] },
    ];

    expect(convertTargetModeTargets(cash, "cash", "pct", 100)).toEqual({
      ok: false,
      reason: "zero_parent_target",
    });
  });
});
