import { describe, expect, it } from "vitest";
import { describeDataWindow, lastCompletedMonth } from "../utils/dataWindow";

const now = new Date("2026-11-02T10:00:00Z");

describe("simulation data window", () => {
  it("names the completed months that a result uses", () => {
    const window = describeDataWindow({
      start: "1994-01-31",
      end: "2026-10-31",
      completedAt: "2026-11-02T08:00:00Z",
      now,
    });

    expect(window).toEqual({
      range: "Jan 1994 – Oct 2026",
      months: "394 months",
      outdated: false,
      outdatedMessage: undefined,
    });
  });

  it("marks a result outdated when a newer month ended after its run", () => {
    const window = describeDataWindow({
      start: "1994-01",
      end: "2026-09",
      completedAt: "2026-10-28T12:00:00Z",
      now,
    });

    expect(window.outdated).toBe(true);
    expect(window.outdatedMessage).toBe(
      "Ran on Oct 28, 2026. Newer completed months may be available. Run again to update."
    );
  });

  it("does not blame a run for a source that publishes late", () => {
    const run = { start: "1994-01", end: "2026-09", completedAt: "2026-11-02T08:00:00Z" };

    expect(describeDataWindow({ ...run, now: new Date("2026-11-20T00:00:00Z") }).outdated).toBe(
      false
    );
    expect(describeDataWindow({ ...run, now: new Date("2026-12-01T00:00:00Z") }).outdated).toBe(
      true
    );
  });

  it("measures against a requested end year", () => {
    const fullYear = { start: "2001-01", end: "2020-12", endYear: 2020, now };
    expect(describeDataWindow({ ...fullYear, completedAt: "2021-03-01T00:00:00Z" }).outdated).toBe(
      false
    );

    const partYear = { start: "2001-01", end: "2020-06", endYear: 2020, now };
    expect(describeDataWindow({ ...partYear, completedAt: "2020-07-10T00:00:00Z" }).outdated).toBe(
      true
    );
    expect(describeDataWindow({ ...partYear, completedAt: "2021-01-05T00:00:00Z" }).outdated).toBe(
      false
    );
  });

  it("judges a result without a run time by its data alone", () => {
    expect(describeDataWindow({ start: "1994-01", end: "2026-10", now }).outdated).toBe(false);
    expect(describeDataWindow({ start: "1994-01", end: "2026-09", now }).outdatedMessage).toBe(
      "Newer completed months may be available. Run again to update."
    );
  });

  it("counts months in UTC at the turn of the year", () => {
    expect(lastCompletedMonth(new Date("2027-01-01T00:30:00Z"))).toBe("2026-12");
    expect(lastCompletedMonth(new Date("2026-12-31T23:30:00Z"))).toBe("2026-11");
  });

  it("names each month that uses an estimated CPI value", () => {
    const run = { start: "1994-01", end: "2026-10", now };
    expect(
      describeDataWindow({ ...run, estimatedCpiMonths: ["2025-10"] }).estimatedCpiMessage
    ).toContain("Oct 2025");
    expect(
      describeDataWindow({ ...run, estimatedCpiMonths: undefined }).estimatedCpiMessage
    ).toBeUndefined();
  });

  it("rejects a window without valid months", () => {
    expect(describeDataWindow({ start: "1994-13", end: "2026-09", now })).toBeNull();
    expect(describeDataWindow({ start: "2026-09", end: "2020-01", now })).toBeNull();
    expect(describeDataWindow({ start: undefined, end: "2026-09", now })).toBeNull();
  });
});
