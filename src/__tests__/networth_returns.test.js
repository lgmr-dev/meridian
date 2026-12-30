import { describe, it, expect } from "vitest";
import {
  modifiedDietzReturn,
  chainLinkTwr,
  xirr,
  computeReturnsTimeline,
} from "../features/networth/returns";

const D = (s) => new Date(s);

describe("modifiedDietzReturn", () => {
  it("no cashflows: equals simple return", () => {
    const r = modifiedDietzReturn({
      openValue: 100,
      closeValue: 110,
      openDate: D("2024-01-01"),
      closeDate: D("2025-01-01"),
      cashflows: [],
    });
    expect(r).toBeCloseTo(0.1, 10);
  });

  it("mid-period deposit, flat market: r ≈ 0", () => {
    const r = modifiedDietzReturn({
      openValue: 10000,
      closeValue: 11000,
      openDate: D("2024-01-01"),
      closeDate: D("2025-01-01"),
      cashflows: [{ date: D("2024-07-02"), amount: 1000 }],
    });
    expect(r).toBeCloseTo(0, 4);
  });

  it("mid-period deposit, rising market: r > 0", () => {
    const r = modifiedDietzReturn({
      openValue: 10000,
      closeValue: 12100,
      openDate: D("2024-01-01"),
      closeDate: D("2025-01-01"),
      cashflows: [{ date: D("2024-07-02"), amount: 1000 }],
    });
    expect(r).toBeCloseTo(1100 / 10500, 3);
  });

  it("zero/negative starting value: returns null", () => {
    const r = modifiedDietzReturn({
      openValue: 0,
      closeValue: 100,
      openDate: D("2024-01-01"),
      closeDate: D("2025-01-01"),
      cashflows: [{ date: D("2024-06-01"), amount: 50 }],
    });
    expect(r).toBeNull();
  });

  it("zero-duration period: returns null", () => {
    const r = modifiedDietzReturn({
      openValue: 100,
      closeValue: 100,
      openDate: D("2024-01-01"),
      closeDate: D("2024-01-01"),
      cashflows: [],
    });
    expect(r).toBeNull();
  });
});

describe("chainLinkTwr", () => {
  it("two periods of +5% each chain to +10.25%", () => {
    const result = chainLinkTwr([
      { r: 0.05, days: 182 },
      { r: 0.05, days: 183 },
    ]);
    expect(result.twrCum).toBeCloseTo(1.05 * 1.05 - 1, 10);
    expect(result.twrAnn).toBeCloseTo(0.1025, 3);
  });

  it("annualization disabled when total span < 30 days", () => {
    const result = chainLinkTwr([{ r: 0.01, days: 10 }]);
    expect(result.twrCum).toBeCloseTo(0.01, 10);
    expect(result.twrAnn).toBeNull();
  });

  it("any null sub-period propagates to null result", () => {
    const result = chainLinkTwr([
      { r: 0.05, days: 100 },
      { r: null, days: 100 },
    ]);
    expect(result.twrCum).toBeNull();
  });

  it("annualized TWR floors at -100% after a wipeout", () => {
    const result = chainLinkTwr([{ r: -1.1, days: 365 }]);
    expect(result.twrCum).toBeNull();
    expect(result.twrAnn).toBeNull();
    expect(result.reason).toBe("wipeout_or_negative_base");
  });

  it("keeps a non-positive capital chain unavailable even if later factors restore its sign", () => {
    const result = chainLinkTwr([
      { r: -2.5, days: 31 },
      { r: -2.5, days: 29 },
    ]);

    expect(result).toEqual({
      twrCum: null,
      twrAnn: null,
      reason: "wipeout_or_negative_base",
    });
  });
});

describe("xirr", () => {
  it("flat market, no flows: rate = simple return", () => {
    const result = xirr([
      { date: D("2023-01-01"), amount: -100 },
      { date: D("2024-01-01"), amount: 110 },
    ]);
    expect(result.converged).toBe(true);
    expect(result.rate).toBeCloseTo(0.1, 4);
    expect(Math.abs(result.rate - 0.1)).toBeLessThanOrEqual(1e-12);
  });

  it.each([7, 1460])(
    "solves one sign change independently of monetary scale over %i days",
    (days) => {
      const results = [100, 1e-9].map((principal) =>
        xirr([
          { date: D("2023-01-01"), amount: -principal },
          {
            date: new Date(Date.UTC(2023, 0, 1 + days)),
            amount: principal * Math.pow(1.07, days / 365),
          },
        ])
      );

      for (const result of results) {
        expect(result.converged).toBe(true);
        expect(result.rate).toBeCloseTo(0.07, 12);
      }
      expect(results[1].rate).toBeCloseTo(results[0].rate, 12);
    }
  );

  it("solves long horizons whose discounting at -99.9% would overflow", () => {
    const result = xirr([
      { date: D("2000-01-01"), amount: -100 },
      { date: new Date(Date.UTC(2000, 0, 1 + 105 * 365)), amount: 100 * Math.pow(1.1, 105) },
    ]);

    expect(result.converged).toBe(true);
    expect(result.rate).toBeCloseTo(0.1, 12);
  });

  describe("closely spaced late flows on a 150-year horizon", () => {
    const lastDay = (offset) => new Date(Date.UTC(2000, 0, 1 + 150 * 365 + offset));
    const descartes = [
      { date: D("2000-01-01"), amount: -1 },
      { date: lastDay(-1), amount: -100 },
      { date: lastDay(0), amount: 98.12526032173406 },
    ];

    it("solves the one-sign-change series", () => {
      const result = xirr(descartes);
      expect(result.converged).toBe(true);
      expect(result.rate).toBeGreaterThan(-0.999);
      expect(result.rate).toBeCloseTo(-0.99899999999999, 13);
    });

    it("solves the certified multi-sign-change series", () => {
      const result = xirr([...descartes, { date: D("2000-12-31"), amount: 0.5 }]);
      expect(result.converged).toBe(true);
      expect(result.rate).toBeCloseTo(-0.99899999999999, 13);
    });

    it("solves the same series through the returns timeline", () => {
      const result = computeReturnsTimeline({
        snapshots: [
          { date: D("2000-01-01"), totalEquity: 1 },
          { date: lastDay(0), totalEquity: 98.12526032173406 },
        ],
        cashflows: [{ date: lastDay(-1), amount: 100 }],
      });
      expect(result.xirr.converged).toBe(true);
      expect(result.xirr.rate).toBeCloseTo(-0.99899999999999, 13);
    });
  });

  it("solves amounts across the supported magnitude range", () => {
    for (const principal of [1e-250, 1e250]) {
      const result = xirr([
        { date: D("2023-01-01"), amount: -principal },
        { date: D("2024-01-01"), amount: principal * 1.07 },
      ]);
      expect(result.converged).toBe(true);
      expect(result.rate).toBeCloseTo(0.07, 12);
    }
  });

  describe("mixed magnitudes whose discount factor alone underflows", () => {
    const day900Years = new Date(Date.UTC(2000, 0, 1 + 900 * 365));
    const growth = [
      { date: D("2000-01-01"), amount: -(2 ** -900) },
      { date: day900Years, amount: 2 ** 900 },
    ];

    it("solves a positive root", () => {
      expect(xirr(growth).rate).toBeCloseTo(3, 12);
    });

    it("solves a negative root", () => {
      const result = xirr([
        { date: D("2000-01-01"), amount: -(2 ** 900) },
        { date: day900Years, amount: 2 ** -900 },
      ]);
      expect(result.rate).toBeCloseTo(-0.75, 12);
    });

    it("solves a certified multi-sign-change root", () => {
      const result = xirr([
        { date: D("2000-01-01"), amount: -(2 ** -880) },
        { date: D("2001-01-01"), amount: 2 ** -882 },
        { date: D("2002-01-01"), amount: -(2 ** -880) },
        { date: new Date(Date.UTC(2000, 0, 1 + 890 * 365)), amount: 2 ** 900 },
      ]);
      expect(result.rate).toBeCloseTo(3, 12);
    });

    it("solves through the returns timeline", () => {
      const result = computeReturnsTimeline({
        snapshots: [
          { date: D("2000-01-01"), totalEquity: 2 ** 900 },
          { date: day900Years, totalEquity: 2 ** -900 },
        ],
        cashflows: [],
      });
      expect(result.xirr.rate).toBeCloseTo(-0.75, 12);
    });
  });

  describe("an uncertain NPV sign is verified, not accepted as a root", () => {
    const daily = (count, small, [penultimate, last]) => [
      ...Array.from({ length: count - 2 }, (_, i) => ({
        date: new Date(Date.UTC(2000, 0, 1 + i)),
        amount: small,
      })),
      { date: new Date(Date.UTC(2000, 0, count - 1)), amount: penultimate },
      { date: new Date(Date.UTC(2000, 0, count)), amount: last },
    ];

    it("certifies a many-date one-sign-change rate to the stated tolerance", () => {
      const result = xirr(daily(10000, -0.01, [-1e6, 1000185.38]));
      expect(result.converged).toBe(true);
      expect(Math.abs(result.rate - 0.019647711470634807)).toBeLessThanOrEqual(1e-10);
    });

    it("certifies a many-date certified multi-sign-change rate to the stated tolerance", () => {
      const flows = daily(10000, -0.01, [-1e6, 1000185.38]);
      flows[1].amount = 0.005;
      flows[2].amount = -0.015;
      const result = xirr(flows);
      expect(result.converged).toBe(true);
      expect(Math.abs(result.rate - 0.019651401415207916)).toBeLessThanOrEqual(1e-10);
    });

    it("refuses an endpoint whose root lies just outside the domain", () => {
      const result = xirr(daily(60000, -(2 ** -900), [-100, 100.6591203101527]));
      expect(result).toMatchObject({ rate: null, converged: false, reason: "no_root" });
    });
  });

  describe("roots just outside an endpoint", () => {
    const annual = (closing) =>
      xirr([
        { date: D("2023-01-01"), amount: -100 },
        { date: D("2024-01-01"), amount: closing },
      ]);

    it("reports a root within the tolerance just outside an endpoint as that endpoint", () => {
      expect(annual(1100.00000005)).toMatchObject({ rate: 10, converged: true });
      expect(annual(0.099999995)).toMatchObject({ rate: -0.999, converged: true });
    });

    it("refuses a root beyond the tolerance outside an endpoint", () => {
      expect(annual(1100.000001)).toMatchObject({ rate: null, reason: "no_root" });
      expect(annual(0.0999999)).toMatchObject({ rate: null, reason: "no_root" });
    });
  });

  it("refuses a rate it cannot certify instead of reporting an unverified one", () => {
    const result = xirr([
      { date: D("2000-01-01"), amount: -1e-12 },
      { date: new Date(Date.UTC(2000, 0, 1 + 182499)), amount: -100 },
      { date: new Date(Date.UTC(2000, 0, 1 + 182500)), amount: 100.00002739589426 },
    ]);
    expect(result).toMatchObject({ rate: null, converged: false, reason: "imprecise_xirr" });
  });

  it("refuses magnitudes beyond the solver's provable range instead of guessing", () => {
    for (const [opening, closing] of [
      [-Number.MIN_VALUE, Number.MIN_VALUE],
      [-2e307, 2.2e307],
    ]) {
      const result = xirr([
        { date: D("2023-01-01"), amount: opening },
        { date: D("2024-01-01"), amount: closing },
      ]);
      expect(result).toMatchObject({
        rate: null,
        converged: false,
        reason: "unsupported_magnitude",
      });
    }
  });

  it("mid-period deposit with appreciation: XIRR > simple return", () => {
    const result = xirr([
      { date: D("2023-01-01"), amount: -10000 },
      { date: D("2023-07-02"), amount: -1000 },
      { date: D("2024-01-01"), amount: 12100 },
    ]);
    expect(result.converged).toBe(true);
    expect(result.rate).toBeGreaterThan(0.1);
    expect(result.rate).toBeLessThan(0.2);
    expect(Math.abs(result.rate - 0.10487271322645521)).toBeLessThanOrEqual(1e-12);
  });

  it("all-positive flows: no sign change → null", () => {
    const result = xirr([
      { date: D("2024-01-01"), amount: 100 },
      { date: D("2025-01-01"), amount: 110 },
    ]);
    expect(result.rate).toBeNull();
    expect(result.reason).toBe("no_sign_change");
  });

  it("insufficient flows: returns null", () => {
    const result = xirr([{ date: D("2024-01-01"), amount: -100 }]);
    expect(result.rate).toBeNull();
    expect(result.reason).toBe("insufficient_flows");
  });

  it("zero-duration flows are undefined, not the default guess", () => {
    const result = xirr([
      { date: D("2024-01-01"), amount: -100 },
      { date: D("2024-01-01"), amount: 100 },
    ]);
    expect(result.rate).toBeNull();
    expect(result.reason).toBe("zero_duration");
  });

  it("non-conventional multi-root flows are surfaced as ambiguous", () => {
    const result = xirr([
      { date: D("2023-01-01"), amount: -100 },
      { date: D("2023-07-01"), amount: 230 },
      { date: D("2024-01-01"), amount: -132 },
    ]);
    expect(result.rate).toBeNull();
    expect(result.reason).toBe("ambiguous_xirr");
  });

  it("solves several sign changes when the running total proves one positive root", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -100 },
      { date: D("2022-01-01"), amount: 10 },
      { date: D("2023-01-01"), amount: -10 },
      { date: D("2024-01-01"), amount: 132 },
    ]);
    expect(result.converged).toBe(true);
    expect(result.rate).toBeCloseTo(0.1, 8);
  });

  it("solves several sign changes when the backward running total proves one negative root", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -100 },
      { date: D("2022-01-01"), amount: 10 },
      { date: D("2023-01-01"), amount: -10 },
      { date: D("2024-01-01"), amount: 73.8 },
    ]);
    expect(result.converged).toBe(true);
    expect(result.rate).toBeCloseTo(-0.1, 8);
  });

  it("refuses when only the forward running total proves its root unique", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -12 },
      { date: D("2022-01-01"), amount: 31 },
      { date: D("2023-01-01"), amount: -15 },
      { date: D("2024-01-01"), amount: 2 },
    ]);
    expect(result).toMatchObject({ rate: null, converged: false, reason: "ambiguous_xirr" });
  });

  it("solves a certified root independently of the flows' monetary scale", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -1e-9 },
      { date: D("2022-01-01"), amount: 1e-10 },
      { date: D("2023-01-01"), amount: -1e-10 },
      { date: D("2024-01-01"), amount: 7.38e-10 },
    ]);
    expect(result.converged).toBe(true);
    expect(result.rate).toBeCloseTo(-0.1, 8);
  });

  it("solves a certified short-horizon, high-rate series to rate accuracy", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -0.19 },
      { date: D("2021-01-06"), amount: 0.14 },
      { date: D("2021-01-09"), amount: -0.07 },
      { date: D("2021-01-12"), amount: 0.13 },
    ]);
    expect(result.converged).toBe(true);
    expect(result.rate).toBeCloseTo(9.9915342970027, 10);
  });

  it("reports no root when the running totals certify none, at any scale", () => {
    for (const scale of [1, 1e-11]) {
      const result = xirr([
        { date: D("2021-01-01"), amount: -100 * scale },
        { date: D("2022-01-01"), amount: 10 * scale },
        { date: D("2023-01-01"), amount: -100 * scale },
      ]);
      expect(result).toMatchObject({ rate: null, converged: false, reason: "no_root" });
    }
  });

  it("returns exactly zero when certified flows sum to zero", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -100 },
      { date: D("2022-01-01"), amount: 10 },
      { date: D("2023-01-01"), amount: -10 },
      { date: D("2024-01-01"), amount: 100 },
    ]);
    expect(result).toMatchObject({ rate: 0, converged: true, method: "exact" });
  });

  it("keeps a certified root on the inclusive upper domain endpoint", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -100 },
      { date: D("2022-01-01"), amount: 11 },
      { date: D("2023-01-01"), amount: -121 },
      { date: D("2024-01-01"), amount: 133100 },
    ]);
    expect(result).toMatchObject({ rate: 10, converged: true });
  });

  it("signs running totals exactly instead of trusting rounded sums", () => {
    const result = xirr([
      { date: D("2021-01-01"), amount: -1 },
      { date: D("2022-01-01"), amount: 1e16 },
      { date: D("2023-01-01"), amount: -1e16 },
      { date: D("2024-01-01"), amount: 1e16 + 2 },
    ]);
    expect(result).toMatchObject({ rate: null, converged: false, reason: "ambiguous_xirr" });
  });

  it("nets same-day flows before sign analysis so XIRR is permutation-invariant", () => {
    const opening = { date: D("2025-01-01"), amount: -100 };
    const closing = { date: D("2026-01-01"), amount: 120 };
    const withdrawal = { date: D("2025-07-01"), amount: 50 };
    const contribution = { date: D("2025-07-01"), amount: -50 };

    const first = xirr([opening, withdrawal, contribution, closing]);
    const second = xirr([opening, contribution, withdrawal, closing]);

    expect(first).toMatchObject({ converged: true });
    expect(second).toMatchObject({ converged: true });
    expect(first.rate).toBeCloseTo(0.2, 8);
    expect(second.rate).toBeCloseTo(first.rate, 12);
  });

  it("nets a nonzero same-day group without weakening genuine multi-date ambiguity", () => {
    const grouped = xirr([
      { date: D("2025-01-01"), amount: -100 },
      { date: D("2025-07-01"), amount: -30 },
      { date: D("2025-07-01"), amount: 10 },
      { date: D("2026-01-01"), amount: 144 },
    ]);
    const equivalent = xirr([
      { date: D("2025-01-01"), amount: -100 },
      { date: D("2025-07-01"), amount: -20 },
      { date: D("2026-01-01"), amount: 144 },
    ]);

    expect(grouped.converged).toBe(true);
    expect(grouped.rate).toBeCloseTo(equivalent.rate, 12);
    expect(Math.abs(grouped.rate - 0.2190032569458197)).toBeLessThanOrEqual(1e-12);
    expect(
      xirr([
        { date: D("2025-01-01"), amount: -100 },
        { date: D("2025-07-01"), amount: 230 },
        { date: D("2026-01-01"), amount: -132 },
      ])
    ).toMatchObject({ rate: null, reason: "ambiguous_xirr" });
  });

  it("nets multi-row same-day flows independently of floating-point insertion order", () => {
    const opening = { date: D("2025-01-01"), amount: -100 };
    const closing = { date: D("2026-01-01"), amount: 120 };
    const sameDay = [
      { date: D("2025-07-01"), amount: 1e16 },
      { date: D("2025-07-01"), amount: -1e16 },
      { date: D("2025-07-01"), amount: 10 },
    ];

    const first = xirr([opening, ...sameDay, closing]);
    const second = xirr([opening, ...sameDay.toReversed(), closing]);

    expect(first.converged).toBe(true);
    expect(second.converged).toBe(true);
    expect(first.rate).toBeCloseTo(second.rate, 12);
  });

  it("finds unique roots through the documented -99.9% lower boundary", () => {
    const inside = xirr([
      { date: D("2023-01-01"), amount: -100 },
      { date: D("2024-01-01"), amount: 0.5 },
    ]);
    const boundary = xirr([
      { date: D("2023-01-01"), amount: -100 },
      { date: D("2024-01-01"), amount: 0.1 },
    ]);
    const outside = xirr([
      { date: D("2023-01-01"), amount: -100 },
      { date: D("2024-01-01"), amount: 0.05 },
    ]);

    expect(inside).toMatchObject({ converged: true });
    expect(inside.rate).toBeCloseTo(-0.995, 6);
    expect(boundary).toMatchObject({ converged: true });
    expect(boundary.rate).toBeCloseTo(-0.999, 6);
    expect(outside).toMatchObject({ rate: null, converged: false, reason: "no_root" });
  });
});

describe("computeReturnsTimeline (integration)", () => {
  it("flat market, no cashflows: TWR == XIRR == simple", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2023-01-01", totalEquity: 10000 },
        { date: "2024-01-01", totalEquity: 11000 },
      ],
      cashflows: [],
    });
    expect(result.simpleAllTimeReturn).toBeCloseTo(0.1, 4);
    expect(result.twrCum).toBeCloseTo(0.1, 4);
    expect(result.twrAnn).toBeCloseTo(0.1, 4);
    expect(result.xirr.rate).toBeCloseTo(0.1, 4);
  });

  it("keeps TWR available while an above-domain XIRR is explicitly unavailable", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2000-01-01", totalEquity: 0.01 },
        { date: "2008-01-01", totalEquity: 2335133.03 },
      ],
      cashflows: [],
    });

    expect(result.twrCum).not.toBeNull();
    expect(result.xirr).toMatchObject({ rate: null, converged: false, reason: "no_root" });
  });

  it("reports XIRR after a withdrawal and a later redeposit", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: D("2021-01-01"), totalEquity: 100 },
        { date: D("2024-01-01"), totalEquity: 132 },
      ],
      cashflows: [
        { date: D("2022-01-01"), amount: -10 },
        { date: D("2023-01-01"), amount: 10 },
      ],
    });
    expect(result.xirr.converged).toBe(true);
    expect(result.xirr.rate).toBeCloseTo(0.1, 8);
  });

  it("makes aggregate TWR unavailable after the first non-positive capital factor", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2024-01-01", totalEquity: 100 },
        { date: "2024-02-01", totalEquity: 100 },
        { date: "2024-03-01", totalEquity: 100 },
      ],
      cashflows: [
        { date: "2024-02-01", amount: 250 },
        { date: "2024-03-01", amount: 250 },
      ],
    });

    expect(result.perPeriod.map(({ r }) => r)).toEqual([-2.5, -2.5]);
    expect(result.twrCum).toBeNull();
    expect(result.twrAnn).toBeNull();
    expect(result.reason).toBe("wipeout_or_negative_base");
  });

  it("mid-period deposit during flat market: simple says 10%, TWR ≈ 0", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2023-01-01", totalEquity: 10000 },
        { date: "2024-01-01", totalEquity: 11000 },
      ],
      cashflows: [{ date: "2023-07-02", amount: 1000 }],
    });
    expect(result.simpleAllTimeReturn).toBeCloseTo(0.1, 4);
    expect(result.twrCum).toBeCloseTo(0, 3);
    expect(result.netContributions).toBe(1000);
  });

  it("single snapshot: returns nulls", () => {
    const result = computeReturnsTimeline({
      snapshots: [{ date: "2024-01-01", totalEquity: 10000 }],
      cashflows: [],
    });
    expect(result.twrCum).toBeNull();
    expect(result.xirr).toBeNull();
    expect(result.reason).toBe("insufficient_snapshots");
  });

  it("includes closing-date cashflows on calendar-day boundaries", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2024-01-01", totalEquity: 10000 },
        { date: "2024-02-01", totalEquity: 11000 },
      ],
      cashflows: [{ date: "2024-02-01", amount: 1000 }],
    });
    expect(result.perPeriod[0].netFlow).toBe(1000);
    expect(result.twrCum).toBeCloseTo(0, 10);
  });

  it("excludes opening-date cashflows from XIRR and contribution totals", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2023-01-01", totalEquity: 10000 },
        { date: "2024-01-01", totalEquity: 11000 },
      ],
      cashflows: [{ date: "2023-01-01", amount: 10000 }],
    });
    expect(result.totalDeposits).toBe(0);
    expect(result.xirr.rate).toBeCloseTo(0.1, 4);
  });

  it("fails closed when duplicate same-date snapshots reach the pure return boundary", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2023-01-01", totalEquity: 10000 },
        { date: "2023-01-01", totalEquity: 10000 },
        { date: "2024-01-01", totalEquity: 11000 },
      ],
      cashflows: [],
    });
    expect(result.twrCum).toBeNull();
    expect(result.perPeriod).toEqual([]);
    expect(result.reason).toBe("duplicate_snapshot_date");
  });

  it("cashflow totals use the same date window as TWR/XIRR", () => {
    const result = computeReturnsTimeline({
      snapshots: [
        { date: "2023-01-01", totalEquity: 10000 },
        { date: "2024-01-01", totalEquity: 11000 },
      ],
      cashflows: [
        { date: "2022-12-31", amount: 5000 },
        { date: "2023-07-02", amount: 1000 },
        { date: "2025-01-01", amount: -2000 },
      ],
    });
    expect(result.totalDeposits).toBe(1000);
    expect(result.totalWithdrawals).toBe(0);
    expect(result.netContributions).toBe(1000);
  });
});
