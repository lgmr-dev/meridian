import { createSafeRecord, getRecordValue, hasRecordValue, setRecordValue } from "./safeRecord";

export const NETWORTH_LOGICAL_TIMESTAMP_PREFIX = "nwts:";
export const LOGICAL_TICKS_PER_MILLISECOND = 1_000_000n;
const LEGACY_CONFIG_DELIVERY_META = { deviceId: "legacy", writtenAt: null, version: 0 };

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

export function jsonEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function safeConfigVersion(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0;
}

export function shouldTakeIncomingDeliveryMeta(currentMeta, incomingMeta) {
  const current = { ...LEGACY_CONFIG_DELIVERY_META, ...(currentMeta || {}) };
  const incoming = { ...LEGACY_CONFIG_DELIVERY_META, ...(incomingMeta || {}) };
  const currentVersion = safeConfigVersion(current.version);
  const incomingVersion = safeConfigVersion(incoming.version);
  if (incomingVersion !== currentVersion) return incomingVersion > currentVersion;
  const currentDevice = String(current.deviceId || "legacy");
  const incomingDevice = String(incoming.deviceId || "legacy");
  if (incomingDevice !== currentDevice) return incomingDevice > currentDevice;
  return timestampValue(incoming.writtenAt) >= timestampValue(current.writtenAt);
}

export function stripConfigMeta(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("_meta" in value)) {
    return value;
  }
  if (Object.keys(value).every((key) => key === "_meta" || key === "value")) {
    return value.value;
  }
  const rest = { ...value };
  delete rest._meta;
  return rest;
}

export function timestampValue(value) {
  if (typeof value === "string" && /^nwts:(0|[1-9]\d*)$/.test(value)) {
    return BigInt(value.slice(NETWORTH_LOGICAL_TIMESTAMP_PREFIX.length));
  }
  if (!value) return 0n;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? BigInt(parsed) * LOGICAL_TICKS_PER_MILLISECOND : 0n;
}

export function takeIncomingTimestamp(currentTimestamp, incomingTimestamp, incomingWinsTie) {
  if (incomingTimestamp > currentTimestamp) return true;
  if (incomingTimestamp < currentTimestamp) return false;
  return incomingWinsTie;
}

export function pruneTombstones(tombstones, ttlMs = null) {
  const now = BigInt(Date.now()) * LOGICAL_TICKS_PER_MILLISECOND;
  const ttlTicks = ttlMs === null ? null : BigInt(ttlMs) * LOGICAL_TICKS_PER_MILLISECOND;
  const result = createSafeRecord();
  for (const [id, ts] of Object.entries(tombstones || {})) {
    const parsed = timestampValue(ts);
    if (!parsed || ttlTicks === null || now - parsed <= ttlTicks) {
      setRecordValue(result, id, ts);
    }
  }
  return result;
}

function typeMismatchValue(defaults, saved, preserveTypeMismatches, mergeStatus) {
  if (preserveTypeMismatches) {
    if (mergeStatus) mergeStatus.typeMismatch = true;
    return saved;
  }
  return clone(defaults);
}

export function deepMerge(defaults, saved, preserveTypeMismatches = false, mergeStatus = null) {
  if (defaults === null || defaults === undefined) return saved;
  if (Array.isArray(defaults)) {
    return Array.isArray(saved)
      ? saved
      : typeMismatchValue(defaults, saved, preserveTypeMismatches, mergeStatus);
  }
  if (typeof defaults !== "object") {
    return typeof saved === typeof defaults
      ? saved
      : typeMismatchValue(defaults, saved, preserveTypeMismatches, mergeStatus);
  }
  if (!isPlainObject(saved)) {
    return typeMismatchValue(defaults, saved, preserveTypeMismatches, mergeStatus);
  }

  const result = { ...defaults };
  for (const key of Object.keys(saved)) {
    if (
      hasRecordValue(defaults, key) &&
      typeof getRecordValue(defaults, key) === "object" &&
      !Array.isArray(getRecordValue(defaults, key)) &&
      getRecordValue(defaults, key) !== null
    ) {
      setRecordValue(
        result,
        key,
        deepMerge(getRecordValue(defaults, key), saved[key], preserveTypeMismatches, mergeStatus)
      );
    } else {
      setRecordValue(result, key, saved[key]);
    }
  }
  return result;
}
