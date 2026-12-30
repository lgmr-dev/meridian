import { isSpecifiedHolding } from "../aggregateHoldings";

export function ibkrImportDatesAreValid(snapshotDate, statementDate) {
  return [snapshotDate, statementDate].every((value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const timestamp = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
  });
}

function normalizedCurrency(code, fallback) {
  return String(code || fallback || "")
    .trim()
    .toUpperCase();
}

function brokerBindingKey(binding) {
  const provider = String(binding?.provider || "").trim();
  const accountId = String(binding?.accountId || "").trim();
  return provider && accountId ? JSON.stringify([provider, accountId]) : null;
}

export function snapshotBrokerImportOwnershipIsUnique(accounts) {
  const bindings = new Set();
  const deliveries = new Set();
  for (const account of accounts || []) {
    const binding = brokerBindingKey(account?.brokerBinding);
    if (binding) {
      if (bindings.has(binding)) return false;
      bindings.add(binding);
    }
    const appliedImportIds = Array.isArray(account?.appliedImportIds)
      ? account.appliedImportIds
      : [];
    for (const statementId of appliedImportIds) {
      const delivery = String(statementId || "").trim();
      if (!delivery) continue;
      if (deliveries.has(delivery)) return false;
      deliveries.add(delivery);
    }
  }
  return true;
}

export function findSnapshotBrokerImportConflict(
  accounts,
  targetAccountId,
  { provider, providerAccountId, statementId }
) {
  const binding = brokerBindingKey({ provider, accountId: providerAccountId });
  const delivery = String(statementId || "").trim();
  for (const account of accounts || []) {
    if (account?.id === targetAccountId) continue;
    if (binding && brokerBindingKey(account?.brokerBinding) === binding) {
      return { reason: "broker_binding", accountId: account?.id, accountName: account?.name };
    }
    const appliedImportIds = Array.isArray(account?.appliedImportIds)
      ? account.appliedImportIds
      : [];
    if (delivery && appliedImportIds.includes(delivery)) {
      return { reason: "statement_delivery", accountId: account?.id, accountName: account?.name };
    }
  }
  return null;
}

export function ibkrPositionFingerprint(account, fallbackCurrency) {
  const rows = [];
  for (const assetClass of account?.assetClasses || []) {
    for (const holding of assetClass?.holdings || []) {
      if (!isSpecifiedHolding(holding)) continue;
      rows.push({
        id: String(holding?.id || ""),
        assetClassId: String(assetClass?.id || ""),
        ticker: String(holding?.ticker || "")
          .trim()
          .toUpperCase(),
        currency: normalizedCurrency(holding?.currency, account?.baseCurrency || fallbackCurrency),
        qty: holding?.qty ?? null,
        costBasis: holding?.costBasis ?? null,
        costBasisKnown: holding?.costBasisKnown === true,
        currentValue: holding?.currentValue ?? null,
      });
    }
  }
  rows.sort((left, right) =>
    `${left.id}\u0000${left.assetClassId}`.localeCompare(`${right.id}\u0000${right.assetClassId}`)
  );
  return JSON.stringify(rows);
}
