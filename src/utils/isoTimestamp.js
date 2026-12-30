const ISO_TIMESTAMP_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isoTimestampMicroseconds(value) {
  if (typeof value !== "string") return 0n;
  if (ISO_DATE_RE.test(value)) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? BigInt(parsed) * 1000n : 0n;
  }
  const match = value.match(ISO_TIMESTAMP_RE);
  if (!match) return 0n;
  const wholeSecondMs = Date.parse(`${match[1]}.000${match[3]}`);
  if (!Number.isFinite(wholeSecondMs)) return 0n;
  const fractionalMicros = BigInt((match[2] || "").padEnd(6, "0") || "0");
  return BigInt(wholeSecondMs) * 1000n + fractionalMicros;
}
