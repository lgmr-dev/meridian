export const NETWORTH_MAX_JSON_BYTES = 32 * 1024 * 1024;
export const IBKR_MAX_STATEMENT_BYTES = 16 * 1024 * 1024;
export const NETWORTH_MAX_SERIALIZED_CHARACTERS = 32 * 1024 * 1024;

export const NETWORTH_MAX_SNAPSHOTS = 100_000;
export const NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT = 10_000;
export const NETWORTH_MAX_CASHFLOWS_PER_SNAPSHOT = 100_000;
export const NETWORTH_MAX_CLASSES_PER_ACCOUNT = 10_000;
export const NETWORTH_MAX_HOLDINGS_PER_ACCOUNT = 100_000;

export function utf8ByteLength(value) {
  const text = String(value ?? "");
  return typeof globalThis.TextEncoder === "function"
    ? new globalThis.TextEncoder().encode(text).byteLength
    : text.length;
}

export function netWorthConfigWithinLimits(config) {
  const snapshots = config?.snapshots;
  if (!Array.isArray(snapshots) || snapshots.length > NETWORTH_MAX_SNAPSHOTS) return false;
  for (const snapshot of snapshots) {
    const accounts = snapshot?.accounts || [];
    const cashflows = snapshot?.cashflows || [];
    if (
      !Array.isArray(accounts) ||
      !Array.isArray(cashflows) ||
      accounts.length > NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT ||
      cashflows.length > NETWORTH_MAX_CASHFLOWS_PER_SNAPSHOT
    ) {
      return false;
    }
    for (const account of accounts) {
      const classes = account?.assetClasses || [];
      if (!Array.isArray(classes) || classes.length > NETWORTH_MAX_CLASSES_PER_ACCOUNT)
        return false;
      let holdingCount = 0;
      for (const assetClass of classes) {
        const holdings = assetClass?.holdings || [];
        if (!Array.isArray(holdings)) return false;
        holdingCount += holdings.length;
        if (holdingCount > NETWORTH_MAX_HOLDINGS_PER_ACCOUNT) return false;
      }
    }
  }
  return true;
}
