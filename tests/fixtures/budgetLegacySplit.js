export function legacySplitTransaction(
  tx,
  {
    amount = -60,
    numerator = 3,
    denominator = 5,
    baseAmount = tx.amount,
    updatedAt = "2026-01-06T00:00:00.000Z",
  } = {}
) {
  const value = { numerator, denominator, baseAmount };
  return {
    ...tx,
    amount,
    updatedAt,
    importSource: tx.importSource || {
      date: tx.date,
      amount: tx.amount,
      currency: tx.currency,
      bank: tx.bank || "",
      payee: tx.payee || "",
      description: tx.description || "",
    },
    householdShare: value,
    householdShareIntent: { value, currency: tx.currency, updatedAt },
  };
}
