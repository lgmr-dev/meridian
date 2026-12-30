export const DEFAULT_TABLE_PREFERENCES = {};
export const EMPTY_TABLE_DISCLOSURES = { groups: {}, categories: {} };
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isBooleanRecord = (value) =>
  isRecord(value) && Object.values(value).every((entry) => typeof entry === "boolean");

export const TABLE_PREFERENCE_OPTIONS = {
  maxSerializedCharacters: 1048576,
  validatePersistedValue: (value) =>
    isRecord(value) &&
    Object.values(value).every(
      (year) =>
        isRecord(year) &&
        Object.keys(year).every((key) => key === "groups" || key === "categories") &&
        (year.groups === undefined || isBooleanRecord(year.groups)) &&
        (year.categories === undefined || isBooleanRecord(year.categories))
    ),
};
