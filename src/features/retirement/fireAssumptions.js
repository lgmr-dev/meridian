export function resolveFireCashFlowAssumptions(cfg) {
  return {
    monthlyExpenses: cfg?.fire?.monthlyExpenses ?? cfg?.retirement?.monthlyWithdrawal ?? 0,
    monthlySavings: cfg?.fire?.monthlySavings ?? cfg?.savings?.monthlyContribution ?? 0,
  };
}
