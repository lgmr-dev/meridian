import { afterEach, describe, expect, it, vi } from "vitest";
import { buildTagIndex, normalizeMerchant, suggestTag } from "../features/budget/autoTag";

function tx(payee, tag, patch = {}) {
  return {
    id: crypto.randomUUID?.() || Math.random().toString(36).slice(2),
    date: "2026-05-01",
    bank: "DKB",
    payee,
    description: "",
    amount: -10,
    currency: "EUR",
    tag,
    ...patch,
  };
}

function cfg(transactions) {
  return {
    years: {
      2026: {
        type: "dynamic",
        months: {
          1: { transactions, manualEntries: {} },
        },
      },
    },
  };
}

function freezeNow() {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 4, 17));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("normalizeMerchant", () => {
  it("falls back to description when payee is empty", () => {
    expect(normalizeMerchant("", "SYNTHGROCER")).toBe("SYNTHGROCER");
  });

  it("returns an empty string for null inputs", () => {
    expect(normalizeMerchant(null, null)).toBe("");
  });

  it("strips accents, dates, and card suffixes", () => {
    expect(normalizeMerchant("EDEKA Köln 04.05.2026 **** 4567", "")).toBe("EDEKA KOLN");
  });

  it("normalizes Portuguese accents", () => {
    expect(normalizeMerchant("AÇOUGUE Pão 17.03.2025", "")).toBe("ACOUGUE PAO");
  });

  it("uppercases German sharp-s to SS", () => {
    expect(normalizeMerchant("Straße", "")).toBe("STRASSE");
  });
});

describe("buildTagIndex and suggestTag", () => {
  it("returns null when count is below the minimum", () => {
    freezeNow();
    const index = buildTagIndex(cfg([tx("SYNTHGROCER", "Mercado")]));

    expect(suggestTag(index, tx("SYNTHGROCER", null), ["Mercado"])).toBeNull();
  });

  it("returns null when winning share is below 0.60", () => {
    freezeNow();
    const index = buildTagIndex(
      cfg([
        tx("SYNTHGROCER", "Mercado"),
        tx("SYNTHGROCER", "Mercado"),
        tx("SYNTHGROCER", "Restaurant"),
        tx("SYNTHGROCER", "Restaurant"),
      ])
    );

    expect(suggestTag(index, tx("SYNTHGROCER", null), ["Mercado", "Restaurant"])).toBeNull();
  });

  it("returns the tag when count and share thresholds pass", () => {
    freezeNow();
    const index = buildTagIndex(
      cfg([
        tx("SYNTHGROCER", "Mercado"),
        tx("SYNTHGROCER", "Mercado"),
        tx("SYNTHGROCER", "Mercado"),
        tx("SYNTHGROCER", "Restaurant"),
      ])
    );

    expect(suggestTag(index, tx("SYNTHGROCER", null), ["Mercado", "Restaurant"])?.tag).toBe(
      "Mercado"
    );
  });

  it("weights recent equal-count history above older history", () => {
    freezeNow();
    const index = buildTagIndex(
      cfg([
        tx("REWE", "Restaurant", { date: "2024-05-17" }),
        tx("REWE", "Restaurant", { date: "2024-05-17" }),
        tx("REWE", "Restaurant", { date: "2024-05-17" }),
        tx("REWE", "Mercado", { date: "2026-04-17" }),
        tx("REWE", "Mercado", { date: "2026-04-17" }),
        tx("REWE", "Mercado", { date: "2026-04-17" }),
      ])
    );

    expect(suggestTag(index, tx("REWE", null), ["Mercado", "Restaurant"])?.tag).toBe("Mercado");
  });

  it("prefers bank-specific history over bank-agnostic history", () => {
    freezeNow();
    const index = buildTagIndex(
      cfg([
        tx("SYNTHSHOP", "Books", { bank: "DKB" }),
        tx("SYNTHSHOP", "Books", { bank: "DKB" }),
        tx("SYNTHSHOP", "Shopping", { bank: "Amex" }),
        tx("SYNTHSHOP", "Shopping", { bank: "Amex" }),
        tx("SYNTHSHOP", "Shopping", { bank: "Amex" }),
        tx("SYNTHSHOP", "Shopping", { bank: "Amex" }),
        tx("SYNTHSHOP", "Shopping", { bank: "Amex" }),
      ])
    );

    expect(
      suggestTag(index, tx("SYNTHSHOP", null, { bank: "DKB" }), ["Books", "Shopping"])?.tag
    ).toBe("Books");
  });

  it("falls back to bank-agnostic history when no bank-specific key exists", () => {
    freezeNow();
    const index = buildTagIndex(
      cfg([tx("ZALANDO", "Clothes", { bank: "DKB" }), tx("ZALANDO", "Clothes", { bank: "DKB" })])
    );

    expect(suggestTag(index, tx("ZALANDO", null, { bank: "Amex" }), ["Clothes"])?.tag).toBe(
      "Clothes"
    );
  });

  it("suppresses tags absent from the current year", () => {
    freezeNow();
    const index = buildTagIndex(cfg([tx("SYNTHGROCER", "Mercado"), tx("SYNTHGROCER", "Mercado")]));

    expect(suggestTag(index, tx("SYNTHGROCER", null), ["Restaurant"])).toBeNull();
  });

  it("extracts real merchant tokens from PayPal descriptions", () => {
    freezeNow();
    const index = buildTagIndex(cfg([tx("UBER", "Transport"), tx("UBER", "Transport")]));

    expect(
      suggestTag(index, tx("PayPal", null, { description: "PP *UBER", bank: "DKB" }), ["Transport"])
        ?.tag
    ).toBe("Transport");
  });

  it("extracts real merchant tokens from Klarna descriptions", () => {
    freezeNow();
    const index = buildTagIndex(cfg([tx("ZALANDO", "Clothes"), tx("ZALANDO", "Clothes")]));

    expect(
      suggestTag(index, tx("KLARNA", null, { description: "Order *ZALANDO", bank: "DKB" }), [
        "Clothes",
      ])?.tag
    ).toBe("Clothes");
  });

  it("returns up to two next-ranked alternatives", () => {
    freezeNow();
    const index = buildTagIndex(
      cfg([
        tx("REWE", "Mercado"),
        tx("REWE", "Mercado"),
        tx("REWE", "Mercado"),
        tx("REWE", "Mercado"),
        tx("REWE", "Mercado"),
        tx("REWE", "Restaurant"),
        tx("REWE", "Restaurant"),
        tx("REWE", "Travel"),
      ])
    );

    const result = suggestTag(index, tx("REWE", null), ["Mercado", "Restaurant", "Travel"]);

    expect(result?.alternatives).toEqual([
      { tag: "Restaurant", count: 2 },
      { tag: "Travel", count: 1 },
    ]);
  });

  it("returns confidence in the closed [0, 1] range", () => {
    freezeNow();
    const index = buildTagIndex(
      cfg([
        tx("SYNTHGROCER", "Mercado"),
        tx("SYNTHGROCER", "Mercado"),
        tx("SYNTHGROCER", "Restaurant"),
      ])
    );

    const result = suggestTag(index, tx("SYNTHGROCER", null), ["Mercado", "Restaurant"]);

    expect(result?.confidence).toBeGreaterThanOrEqual(0);
    expect(result?.confidence).toBeLessThanOrEqual(1);
  });

  it("does NOT double-count a single bank-less transaction", () => {
    const index = buildTagIndex(cfg([tx("SYNTHGROCER", "Mercado", { bank: "" })]));
    const result = suggestTag(index, tx("SYNTHGROCER", null, { bank: "DKB" }), ["Mercado"]);
    expect(result).toBeNull();

    const result2 = suggestTag(index, tx("SYNTHGROCER", null, { bank: "" }), ["Mercado"]);
    expect(result2).toBeNull();
  });
});
