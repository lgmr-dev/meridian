export function createSafeRecord() {
  return Object.create(null);
}

export function hasRecordValue(record, key) {
  return record != null && Object.prototype.hasOwnProperty.call(record, String(key));
}

export function getRecordValue(record, key, fallback) {
  return hasRecordValue(record, key) ? record[String(key)] : fallback;
}

export function setRecordValue(record, key, value) {
  Object.defineProperty(record, String(key), {
    value,
    configurable: true,
    enumerable: true,
    writable: true,
  });
  return value;
}

export function deleteRecordValue(record, key) {
  if (!hasRecordValue(record, key)) return false;
  return Reflect.deleteProperty(record, String(key));
}

export function copySafeRecord(...records) {
  const result = createSafeRecord();
  for (const record of records) {
    for (const [key, value] of Object.entries(record || {})) setRecordValue(result, key, value);
  }
  return result;
}

export function ensureRecordValue(record, key) {
  const existing = getRecordValue(record, key, null);
  if (existing && typeof existing === "object" && !Array.isArray(existing)) return existing;
  return setRecordValue(record, key, createSafeRecord());
}
