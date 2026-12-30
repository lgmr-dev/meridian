import { describe, expect, it } from "vitest";
import {
  applyBudgetTransactionReview,
  budgetImportSourceSnapshots,
  householdShareAmount,
  isValidBudgetTransactionReview,
  retainBudgetImportSource,
} from "../features/budget/importAdjustments";
import {
  matchImportedTransactionsDetailed,
  transactionImportFingerprint,
} from "../features/budget/importHash";
import { reconcileBudgetTransactionLocations } from "../features/budget/schema";
import sourceOrder from "../../tests/fixtures/budget_source_evidence_order.json";
import { legacySplitTransaction } from "../../tests/fixtures/budgetLegacySplit";

const original = {
  id: "synthetic",
  date: "2026-01-05",
  amount: -100,
  currency: "EUR",
  bank: "DKB",
  payee: "Synthetic restaurant",
  description: "Bank description",
  note: "",
};

describe("Budget manual review, legacy split compatibility and immutable import source", () => {
  it("authors canonical source evidence before Save while leaving no-op records untouched", () => {
    expect(applyBudgetTransactionReview(original, { amount: original.amount })).toBe(original);
    expect(original.importSourceEvidence).toBeUndefined();
    const authored = applyBudgetTransactionReview(
      original,
      { amount: -80 },
      "2026-01-06T00:00:00.000Z"
    );
    expect(authored.importSourceEvidence).toEqual([
      { source: authored.importSource, fingerprint: transactionImportFingerprint(original) },
    ]);
    expect(retainBudgetImportSource(authored, original)).toEqual(authored);
    expect(applyBudgetTransactionReview(authored, { amount: -80 })).toBe(authored);
  });
  it("matches the shared cross-runtime source projection order for floats and Unicode at equal clocks", () => {
    for (const field of ["amount", "payee"]) {
      const values = sourceOrder[field === "amount" ? "amounts" : "payees"];
      const records = values.map((value) => ({
        ...original,
        updatedAt: "2026-01-06T00:00:00.000Z",
        importSource: { ...original, [field]: value },
      }));
      const forward = records.reduce((left, right) => retainBudgetImportSource(left, right));
      const reverse = [...records]
        .reverse()
        .reduce((left, right) => retainBudgetImportSource(left, right));
      expect(
        budgetImportSourceSnapshots(forward).map((entry) =>
          Object.is(entry[field], -0) ? 0 : entry[field]
        )
      ).toEqual(sourceOrder[field === "amount" ? "orderedAmounts" : "orderedPayees"]);
      expect(forward.importSourceEvidence).toEqual(reverse.importSourceEvidence);
    }
  });
  it("preserves legacy split basis and currency before resolving conflicting source projections", () => {
    const legacy = {
      ...original,
      amount: -60,
      importSource: { ...original },
      householdShare: { numerator: 3, denominator: 5 },
      updatedAt: "2026-01-06T00:00:00.000Z",
    };
    const peer = {
      ...original,
      amount: -60,
      importSource: { ...original, amount: -10, currency: "JPY" },
      updatedAt: "2026-01-07T00:00:00.000Z",
    };
    const merged = retainBudgetImportSource(peer, legacy);
    expect(merged.amount).toBe(-60);
    expect(merged.importSource.currency).toBe("JPY");
    expect(merged.householdShareIntent).toEqual({
      value: { numerator: 3, denominator: 5, baseAmount: -100 },
      currency: "EUR",
      updatedAt: legacy.updatedAt,
    });
    expect(merged.householdShare).toEqual(merged.householdShareIntent.value);
    expect(budgetImportSourceSnapshots(merged)).toHaveLength(2);
    expect(isValidBudgetTransactionReview(merged)).toBe(true);
    expect(
      retainBudgetImportSource({ ...peer, currency: "JPY" }, legacy).householdShare
    ).toBeNull();
    const ambiguous = { ...merged, householdShareIntent: { ...merged.householdShareIntent } };
    delete ambiguous.householdShareIntent.currency;
    expect(isValidBudgetTransactionReview(ambiguous)).toBe(false);
    const unanchored = { ...legacy, importSourceEvidence: merged.importSourceEvidence };
    expect(isValidBudgetTransactionReview(unanchored)).toBe(false);
    const authored = applyBudgetTransactionReview(
      merged,
      { amount: -50 },
      "2026-01-08T00:00:00.000Z"
    );
    expect(authored).toMatchObject({ amount: -50, householdShareIntent: { value: null } });
    expect(isValidBudgetTransactionReview(authored)).toBe(true);
  });

  it("retains fingerprint-only evidence and deduplicates matching transaction candidates", () => {
    const source = applyBudgetTransactionReview(original, { amount: -80 });
    const alias = { ...original, amount: -90, importFingerprint: "legacy-alias" };
    const merged = retainBudgetImportSource(alias, source);
    for (const incoming of [original, { importFingerprint: "legacy-alias" }]) {
      expect(matchImportedTransactionsDetailed([incoming], [merged])[0].candidates).toEqual([
        merged,
      ]);
    }
    expect(retainBudgetImportSource(merged, alias)).toEqual(merged);
  });

  it.each([
    null,
    {},
    [],
    [{}],
    [{ source: null }],
    [{ fingerprint: 3 }],
    [{ fingerprint: "" }],
    [{ fingerprint: "x", unknown: true }],
    Array.from({ length: 257 }, (_, i) => ({ fingerprint: String(i) })),
  ])("rejects malformed or oversized source evidence %j", (importSourceEvidence) => {
    expect(isValidBudgetTransactionReview({ ...original, importSourceEvidence })).toBe(false);
  });

  it("never truncates an overflowing evidence union", () => {
    const one = {
      ...original,
      importSourceEvidence: Array.from({ length: 256 }, (_, i) => ({ fingerprint: String(i) })),
    };
    expect(() =>
      retainBudgetImportSource(one, { ...original, importFingerprint: "extra" })
    ).toThrow("invalid_import_source_evidence");
  });
  it("preserves saved split amounts and allows manual overrides without changing bank evidence", () => {
    const bank = { ...original, amount: -180 };
    const adjusted = applyBudgetTransactionReview(bank, { amount: -80 });
    const split = legacySplitTransaction(adjusted, { amount: -48 });
    expect(split).toMatchObject({
      amount: -48,
      importSource: { amount: -180 },
      householdShare: { numerator: 3, denominator: 5, baseAmount: -80 },
      householdShareIntent: { value: { baseAmount: -80 } },
    });
    expect(isValidBudgetTransactionReview(split)).toBe(true);
    expect(applyBudgetTransactionReview(split, {})).toBe(split);
    expect(applyBudgetTransactionReview(split, { amount: -48 })).toBe(split);
    expect(applyBudgetTransactionReview(split, { note: "Keep amount" })).toMatchObject({
      amount: -48,
      householdShare: split.householdShare,
    });
    const overridden = applyBudgetTransactionReview(
      split,
      { amount: -40 },
      "2026-01-07T00:00:00.000Z"
    );
    expect(overridden).toMatchObject({
      amount: -40,
      householdShare: null,
      householdShareIntent: { value: null },
    });
    expect(applyBudgetTransactionReview(overridden, { amount: -80 }).amount).toBe(-80);
    expect(transactionImportFingerprint(split)).toBe(transactionImportFingerprint(bank));
    const legacy = { ...split, amount: -108, householdShare: { numerator: 3, denominator: 5 } };
    delete legacy.householdShareIntent;
    expect(isValidBudgetTransactionReview(legacy)).toBe(true);
    expect(applyBudgetTransactionReview(legacy, {}).amount).toBe(-108);
    expect(
      isValidBudgetTransactionReview({
        ...split,
        householdShare: { ...split.householdShare, baseAmount: -180 },
      })
    ).toBe(false);
  });

  it("merges equal-clock split bases deterministically without changing financial amounts", () => {
    const left = legacySplitTransaction(original, { amount: 0, numerator: 0, baseAmount: -80 });
    const right = legacySplitTransaction(original, { amount: 0, numerator: 0, baseAmount: -40 });
    expect(retainBudgetImportSource(left, right)).toEqual(retainBudgetImportSource(right, left));
    expect(retainBudgetImportSource(left, right).householdShare.baseAmount).toBe(-40);
  });
  it("does not donate review evidence across a replaced year or root generation", () => {
    const reviewed = legacySplitTransaction(original);
    const config = (record, incarnationId) => ({
      years: {
        2026: {
          type: "dynamic",
          incarnationId,
          incarnationCreatedAt: "2026-01-07T00:00:00.000Z",
          months: { 1: { transactions: [record] } },
        },
      },
    });
    const older = config(reviewed, "old-year");
    const replacement = config(original, "new-year");
    expect(
      reconcileBudgetTransactionLocations(replacement, older).years[2026].months[1].transactions[0]
        .importSource
    ).toBeUndefined();
    const replacedRoot = {
      ...older,
      replacementId: "root-new",
      replacementCreatedAt: "2026-01-08T00:00:00.000Z",
      years: config(original, "old-year").years,
    };
    expect(
      reconcileBudgetTransactionLocations(replacedRoot, older).years[2026].months[1].transactions[0]
        .importSource
    ).toBeUndefined();
  });
  it.each([
    [-100, "EUR", 3, 5, -60],
    [100, "EUR", 3, 5, 60],
    [-0.01, "EUR", 1, 2, -0.01],
    [0.01, "EUR", 1, 2, 0.01],
    [-1.005, "EUR", 1, 1, -1.01],
    [100, "JPY", 1, 3, 33],
    [-1, "KWD", 1, 3, -0.333],
    [1, "CLF", 1, 3, 0.3333],
    [-100, "EUR", 0, 5, 0],
    [0, "EUR", 1, 1, 0],
  ])("rounds %s %s times %s/%s to %s", (amount, currency, numerator, denominator, expected) => {
    expect(householdShareAmount(amount, currency, { numerator, denominator })).toBe(expected);
  });

  it.each([
    { numerator: 1, denominator: 0 },
    { numerator: -1, denominator: 2 },
    { numerator: 3, denominator: 2 },
    { numerator: 1.5, denominator: 2 },
    { numerator: true, denominator: 2 },
    { numerator: 1, denominator: 1_000_001 },
    { numerator: "1", denominator: 2 },
    { numerator: 1, denominator: 2, baseAmount: Infinity },
    { numerator: 1, denominator: 2, baseAmount: "-80" },
    { numerator: 1, denominator: 2, baseAmount: null },
    null,
    [],
  ])("rejects invalid fractions %j", (share) => {
    expect(() => householdShareAmount(-100, "EUR", share)).toThrow();
  });

  it("keeps bank evidence and duplicate identity after all review edits", () => {
    const edited = applyBudgetTransactionReview(original, {
      payee: "Household dinner",
      note: "Retain three fifths",
      amount: -60,
    });
    expect(edited).toMatchObject({
      amount: -60,
      payee: "Household dinner",
      note: "Retain three fifths",
      importSource: { amount: -100, payee: original.payee, description: original.description },
    });
    expect(original.amount).toBe(-100);
    expect(transactionImportFingerprint(edited)).toBe(transactionImportFingerprint(original));
    const withoutFingerprint = { ...edited };
    delete withoutFingerprint.importFingerprint;
    expect(transactionImportFingerprint(withoutFingerprint)).toBe(
      transactionImportFingerprint(original)
    );
    expect(matchImportedTransactionsDetailed([original], [edited])[0].candidates).toEqual([edited]);
    expect(applyBudgetTransactionReview(edited, {})).toBe(edited);
    expect(applyBudgetTransactionReview(edited, { amount: -50 }).amount).toBe(-50);
    expect(applyBudgetTransactionReview(edited, { amount: -70 })).toMatchObject({
      amount: -70,
      importSource: edited.importSource,
    });
    expect(edited).not.toHaveProperty("householdShare");
    expect(edited).not.toHaveProperty("householdShareIntent");
    expect(applyBudgetTransactionReview(edited, { amount: -100 }).amount).toBe(-100);
  });

  it("clears a dormant legacy split intent on actual amount changes, not on no-ops", () => {
    const shared = legacySplitTransaction(original);
    const dormant = retainBudgetImportSource(
      { ...original, amount: -70, updatedAt: "2026-01-07T00:00:00.000Z" },
      shared
    );
    expect(dormant.householdShare).toBeNull();
    expect(applyBudgetTransactionReview(dormant, { amount: -70 })).toBe(dormant);
    for (const patch of [{ amount: -80 }, { amount: -80, note: "Adjusted" }]) {
      const cleared = applyBudgetTransactionReview(dormant, patch, "2026-01-08T00:00:00.000Z");
      expect(cleared).toMatchObject({
        amount: -80,
        householdShare: null,
        householdShareIntent: { value: null, updatedAt: "2026-01-08T00:00:00.000Z" },
      });
    }
  });

  it("rejects malformed persisted metadata and mismatched fraction amounts/currencies", () => {
    expect(isValidBudgetTransactionReview(original)).toBe(true);
    const valid = legacySplitTransaction(original);
    expect(isValidBudgetTransactionReview(valid)).toBe(true);
    for (const patch of [
      { amount: -61 },
      { currency: "USD" },
      { importSource: null },
      { importSource: { ...valid.importSource, date: "2026-02-30" } },
    ]) {
      expect(isValidBudgetTransactionReview({ ...valid, ...patch })).toBe(false);
    }
    expect(() => applyBudgetTransactionReview(original, { amount: NaN })).toThrow();
    expect(() =>
      applyBudgetTransactionReview(original, {
        amount: -59,
        householdShare: { numerator: 3, denominator: 5 },
      })
    ).toThrow();
  });

  it("retains additive evidence for old-client edits without overriding amount or currency intent", () => {
    const edited = legacySplitTransaction(original);
    const olderClient = { ...original, amount: -60, note: "New note" };
    expect(retainBudgetImportSource(olderClient, edited)).toMatchObject({
      note: "New note",
      importSource: edited.importSource,
      householdShare: edited.householdShare,
    });
    expect(
      retainBudgetImportSource({ ...olderClient, amount: -70 }, edited).householdShare
    ).toBeNull();
    expect(
      retainBudgetImportSource({ ...olderClient, currency: "USD" }, edited).householdShare
    ).toBeNull();
    expect(
      retainBudgetImportSource(
        { ...olderClient, householdShare: null, updatedAt: "2026-01-07T00:00:00.000Z" },
        edited
      ).householdShare
    ).toBeNull();
  });

  it("rejects retired split authoring atomically", () => {
    const before = globalThis.structuredClone(original);
    expect(() =>
      applyBudgetTransactionReview(original, {
        amount: -60,
        householdShare: { numerator: 3, denominator: 5 },
      })
    ).toThrow("invalid_transaction_review");
    expect(original).toEqual(before);
  });
});
