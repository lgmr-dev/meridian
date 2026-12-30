export const RETIREMENT_RESULT_MAX_PERSISTED_CHARACTERS = 384 * 1024;
export const RETIREMENT_SESSION_ONLY_FIELDS = ["result.sample_paths"];
export const RETIREMENT_RESULT_PERSISTENCE_SCHEMA_VERSION = 1;

export function compactRetirementResultsForPersistence(value) {
  if (!Array.isArray(value?.result?.sample_paths) || value.result.sample_paths.length === 0) {
    return value;
  }

  const persistedResult = { ...value.result };
  delete persistedResult.sample_paths;
  return {
    ...value,
    result: persistedResult,
    _persistence: {
      schema_version: RETIREMENT_RESULT_PERSISTENCE_SCHEMA_VERSION,
      omitted_fields: [...RETIREMENT_SESSION_ONLY_FIELDS],
    },
  };
}

export const RETIREMENT_RESULT_PERSISTENCE_OPTIONS = Object.freeze({
  maxSerializedCharacters: RETIREMENT_RESULT_MAX_PERSISTED_CHARACTERS,
  discardStoredOnFailure: true,
  toPersistedValue: compactRetirementResultsForPersistence,
});
