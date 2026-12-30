import { getRecordValue } from "../../utils/safeRecord";

function asciiJsonString(value) {
  return JSON.stringify(String(value)).replace(
    /[\u007f-\uffff]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

export function budgetMergeTieKey(value) {
  if (value === null || value === undefined) return "n";
  if (typeof value === "boolean") return value ? "b1" : "b0";
  if (typeof value === "number") {
    const serialized = JSON.stringify(value);
    return `d${serialized === undefined ? "null" : serialized}`;
  }
  if (typeof value === "string") return `s${asciiJsonString(value)}`;
  if (Array.isArray(value)) return `a[${value.map(budgetMergeTieKey).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).sort((left, right) => {
      const leftKey = asciiJsonString(left);
      const rightKey = asciiJsonString(right);
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    return `o{${keys.map((key) => `${asciiJsonString(key)}:${budgetMergeTieKey(getRecordValue(value, key))}`).join(",")}}`;
  }
  return "n";
}
