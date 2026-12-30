import { getRecordValue } from "./safeRecord";

const CATEGORY_KEY_PREFIX = "category-v2:";

export function tupleIdentityKey(prefix, ...parts) {
  return `${String(prefix)}:${JSON.stringify(parts.map((part) => String(part ?? "")))}`;
}

export function categoryIdentityKey(person, category) {
  return tupleIdentityKey(CATEGORY_KEY_PREFIX.slice(0, -1), person, category);
}

export function parseCategoryIdentityKey(key) {
  if (typeof key !== "string" || !key.startsWith(CATEGORY_KEY_PREFIX)) return null;
  try {
    const tuple = JSON.parse(key.slice(CATEGORY_KEY_PREFIX.length));
    return Array.isArray(tuple) &&
      tuple.length === 2 &&
      tuple.every((part) => typeof part === "string")
      ? tuple
      : null;
  } catch {
    return null;
  }
}

export function legacyCategoryIdentityKey(person, category) {
  return `${person ?? ""}::${category ?? ""}`;
}

export function getCategoryMetadataValue(map, person, category, fallback) {
  const canonical = categoryIdentityKey(person, category);
  const canonicalValue = getRecordValue(map, canonical, undefined);
  if (canonicalValue !== undefined) return canonicalValue;
  return getRecordValue(map, legacyCategoryIdentityKey(person, category), fallback);
}
