import { describe, expect, it, vi } from "vitest";
import { buildTagIndex, suggestTag } from "../features/budget/autoTag";
import {
  findImportRuleMatch,
  makeSuppressAutoTagRule,
  mergeImportRules,
  normalizeImportRules,
} from "../features/budget/importRules";

function tx(id, patch = {}) {
  return {
    id,
    date: "2026-01-05",
    bank: "DKB",
    payee: "Cafe  Central",
    description: "Card payment",
    amount: -10,
    currency: "EUR",
    tag: null,
    ...patch,
  };
}

describe("Budget import rules", () => {
  it("matches future rows by normalized bank, merchant, currency, and direction without using date", () => {
    const rule = makeSuppressAutoTagRule(tx("first"), "2026-05-31T10:00:00.000Z");

    expect(
      findImportRuleMatch(
        [rule],
        tx("future", {
          date: "2026-02-05",
          payee: "Cafe Central 20260205",
        })
      )
    ).toMatchObject({ action: "suppress_auto_tag" });
  });

  it("does not suppress adjacent rows with a different merchant", () => {
    const rule = makeSuppressAutoTagRule(tx("first"), "2026-05-31T10:00:00.000Z");

    expect(findImportRuleMatch([rule], tx("other", { payee: "Book Shop" }))).toBeNull();
  });

  it("lets suppression win over an otherwise high-confidence auto-tag suggestion", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 4, 31));
    const history = {
      years: {
        2026: {
          type: "dynamic",
          months: {
            1: {
              transactions: Array.from({ length: 5 }, (_, idx) =>
                tx(`hist-${idx}`, { payee: "Cafe Central", tag: "Restaurants" })
              ),
            },
          },
        },
      },
    };
    const imported = tx("future", { payee: "Cafe Central" });
    const suggestion = suggestTag(buildTagIndex(history), imported, ["Restaurants"]);
    const rule = makeSuppressAutoTagRule(imported, "2026-05-31T10:00:00.000Z");

    expect(suggestion).toMatchObject({ tag: "Restaurants" });
    expect(findImportRuleMatch([rule], imported)).toMatchObject({ action: "suppress_auto_tag" });
  });

  it("normalizes and dedupes rules by keeping the newest matching rule", () => {
    const older = makeSuppressAutoTagRule(tx("old"), "2026-05-31T10:00:00.000Z");
    const newer = {
      ...makeSuppressAutoTagRule(tx("new"), "2026-05-31T10:05:00.000Z"),
      reason: "newer",
    };

    expect(normalizeImportRules([older, newer])).toHaveLength(1);
    expect(mergeImportRules([older], [newer])[0]).toMatchObject({ reason: "newer" });
  });

  it("converges divergent matching rules with the same write clock", () => {
    const left = makeSuppressAutoTagRule(tx("left"), "2026-05-31T10:00:00.000Z");
    const right = { ...left, reason: "right" };

    expect(mergeImportRules([left], [right])).toEqual(mergeImportRules([right], [left]));
  });

  it("does not let untagged skipped-like transactions train auto-tagging", () => {
    const index = buildTagIndex({
      years: {
        2026: {
          type: "dynamic",
          months: {
            1: {
              transactions: [tx("untagged", { payee: "Cafe Central", tag: null })],
            },
          },
        },
      },
    });

    expect(suggestTag(index, tx("future", { payee: "Cafe Central" }), ["Restaurants"])).toBeNull();
  });
});
