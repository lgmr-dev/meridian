import { getRecordValue } from "../../utils/safeRecord";

export function sortTagOptions(tags = [], lang = "en", displayNames = {}) {
  const label = (tag) => String(getRecordValue(displayNames, tag) || tag);
  return [...tags].sort((a, b) => label(a).localeCompare(label(b), lang, { sensitivity: "base" }));
}
