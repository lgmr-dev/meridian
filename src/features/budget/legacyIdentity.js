function stableHash(value) {
  let hash = 0x811c9dc5;
  const text = String(value);
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function serializeLegacyBudgetIdPart(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    return JSON.stringify(value);
  }
  return "null";
}

export function serializeLegacyBudgetIdParts(parts) {
  return `[${parts.map(serializeLegacyBudgetIdPart).join(",")}]`;
}

export function makeLegacyBudgetId(kind, ...parts) {
  return `legacy-${kind}-${stableHash(serializeLegacyBudgetIdParts(parts))}`;
}
