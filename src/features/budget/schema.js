import { isValidBudgetDate } from "../../utils/isoDate";
import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";
import { isValidBudgetTransactionReview, retainBudgetImportSource } from "./importAdjustments";
import { getRecordValue, setRecordValue } from "../../utils/safeRecord";
import { budgetMergeTieKey } from "./mergeOrder";
import { budgetCatalogMetadataIssues } from "./catalog";
import {
  getBudgetLibraryDefinition,
  getBudgetLibraryFinancialType,
  isBudgetLibraryBuiltinId,
} from "./library";
import {
  applyBudgetDeletionBarriers,
  expandBudgetRowDeletions,
  mergeBudgetRowDeletions,
} from "./deletion";
import { makeLegacyBudgetId } from "./legacyIdentity";
import { budgetDeletionCausalityIssues } from "./deletionCausality";
export { budgetMergeTieKey } from "./mergeOrder";
export { makeLegacyBudgetId, serializeLegacyBudgetIdParts } from "./legacyIdentity";

export const BUDGET_SCHEMA_VERSION = 2;
export const BUDGET_GROUP_TYPES = new Set(["income", "expense", "discretionary", "savings"]);
export const BUDGET_MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const LEGACY_RECORD_CLOCK = "1970-01-01T00:00:00.000Z";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const LIBRARY_KINDS = new Set(["group", "category", "item"]);
const LIBRARY_TYPES = new Set(["income", "expense", "discretionary", "savings"]);
const LIBRARY_CUSTOM_ID = /^custom:[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const LIBRARY_FIELDS = new Set([
  "id",
  "kind",
  "name",
  "type",
  "localizedNames",
  "updatedAt",
  "retired",
  "originKey",
  "financialType",
  "deletedAt",
]);
const libraryName = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  [...value].length <= 200 &&
  value === value.trim() &&
  [...value].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);
const legacyLibraryName = (value) => typeof value === "string" && Boolean(value.trim());

function validateBudgetLibrary(issues, config) {
  const library = config.catalogLibrary;
  const definitions = new Map();
  const add = (path, message) => issue(issues, "catalog_library", path, message);
  if (library !== undefined) {
    if (
      !isPlainObject(library) ||
      library.version !== 1 ||
      Object.keys(library).some((key) => !["version", "definitions"].includes(key)) ||
      !Array.isArray(library.definitions) ||
      library.definitions.length > 2000
    ) {
      add("catalogLibrary", "Budget library requires version 1 and at most 2000 definitions");
    } else {
      library.definitions.forEach((definition, index) => {
        const path = `catalogLibrary.definitions.${index}`;
        if (
          !isPlainObject(definition) ||
          Object.keys(definition).some((key) => !LIBRARY_FIELDS.has(key)) ||
          !LIBRARY_CUSTOM_ID.test(typeof definition.id === "string" ? definition.id : "") ||
          !LIBRARY_KINDS.has(definition.kind) ||
          !("originKey" in definition
            ? legacyLibraryName(definition.name)
            : libraryName(definition.name)) ||
          !isValidBudgetTimestamp(definition.updatedAt) ||
          (definition.kind === "group"
            ? !LIBRARY_TYPES.has(definition.type)
            : "type" in definition) ||
          ("retired" in definition && typeof definition.retired !== "boolean") ||
          ("financialType" in definition &&
            (!["income", "expense"].includes(definition.financialType) ||
              (definition.type &&
                (definition.type === "income" ? "income" : "expense") !==
                  definition.financialType))) ||
          ("deletedAt" in definition &&
            (!isValidBudgetTimestamp(definition.deletedAt) || definition.retired !== true)) ||
          ("originKey" in definition &&
            (typeof definition.originKey !== "string" || !definition.originKey.trim())) ||
          definitions.has(definition.id)
        ) {
          add(path, "Budget custom definition is invalid or duplicated");
          return;
        }
        const validLabel =
          "originKey" in definition
            ? (label) => legacyLibraryName(label) && [...label].length <= 200
            : libraryName;
        if (
          "localizedNames" in definition &&
          (!isPlainObject(definition.localizedNames) ||
            Object.keys(definition.localizedNames).length !== 2 ||
            !validLabel(definition.localizedNames.en) ||
            !validLabel(definition.localizedNames["pt-BR"]))
        ) {
          add(
            `${path}.localizedNames`,
            "Budget library labels require bounded English and Portuguese names"
          );
          return;
        }
        definitions.set(definition.id, definition);
      });
    }
  }
  const safeConfig = { catalogLibrary: { version: 1, definitions: [...definitions.values()] } };
  const node = (value, kind, financialType, path, barriers) => {
    if (!isPlainObject(value)) return;
    const barrier = isPlainObject(barriers) ? getRecordValue(barriers, value.id) : null;
    if (isPlainObject(barrier) && barrier.kind !== kind)
      add(`${path}.id`, "Budget row deletion kind conflicts with its live identity");
    if ("tableHidden" in value && typeof value.tableHidden !== "boolean") {
      add(`${path}.tableHidden`, "Budget table visibility must be boolean");
    }
    if (!("libraryDefinitionId" in value)) return;
    const id = value.libraryDefinitionId;
    const known = typeof id === "string" && (isBudgetLibraryBuiltinId(id) || definitions.has(id));
    const definition = known ? getBudgetLibraryDefinition(safeConfig, id) : null;
    if (
      !definition ||
      (getBudgetLibraryFinancialType(definition) &&
        getBudgetLibraryFinancialType(definition) !==
          (financialType === "income" ? "income" : "expense"))
    ) {
      add(
        `${path}.libraryDefinitionId`,
        "Budget library reference must resolve to a compatible financial purpose"
      );
    }
  };
  for (const [year, yearData] of Object.entries(isPlainObject(config.years) ? config.years : {})) {
    if (isPlainObject(yearData) && "rowDeletionTombstones" in yearData) {
      const barriers = yearData.rowDeletionTombstones;
      if (!isPlainObject(barriers))
        add(`years.${year}.rowDeletionTombstones`, "Budget row deletions require an identity map");
      else
        for (const [id, barrier] of Object.entries(barriers)) {
          if (
            !id.trim() ||
            id !== id.trim() ||
            !isPlainObject(barrier) ||
            Object.keys(barrier).some(
              (key) => !["kind", "deletedAt", "alias", "transactionIds", "causeIds"].includes(key)
            ) ||
            !LIBRARY_KINDS.has(barrier.kind) ||
            !isValidBudgetTimestamp(barrier.deletedAt) ||
            ("alias" in barrier &&
              (barrier.kind !== "item" || !legacyLibraryName(barrier.alias))) ||
            ("transactionIds" in barrier &&
              (barrier.kind !== "item" ||
                !Array.isArray(barrier.transactionIds) ||
                barrier.transactionIds.some(
                  (txId) => typeof txId !== "string" || !txId.trim() || txId !== txId.trim()
                ) ||
                new Set(barrier.transactionIds).size !== barrier.transactionIds.length))
          )
            add(`years.${year}.rowDeletionTombstones.${id}`, "Budget row deletion is invalid");
        }
    }
    if (!Array.isArray(yearData?.groups)) continue;
    yearData.groups.forEach((group, gi) => {
      const path = `years.${year}.groups.${gi}`;
      node(group, "group", group?.type, path, yearData.rowDeletionTombstones);
      if (!Array.isArray(group?.categories)) return;
      group.categories.forEach((category, ci) => {
        const categoryPath = `${path}.categories.${ci}`;
        node(category, "category", group?.type, categoryPath, yearData.rowDeletionTombstones);
        if (!Array.isArray(category?.items)) return;
        category.items.forEach((item, ii) =>
          node(
            item,
            "item",
            group?.type,
            `${categoryPath}.items.${ii}`,
            yearData.rowDeletionTombstones
          )
        );
      });
    });
  }
}

export function budgetLibraryMetadataIssues(config) {
  const issues = [];
  if (isPlainObject(config)) {
    validateBudgetLibrary(issues, config);
    issues.push(...budgetDeletionCausalityIssues(config, isValidBudgetTimestamp));
  }
  return issues;
}

const BUDGET_TIMESTAMP_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):(\d{2}))$/;

export function isLexicallyValidBudgetTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = value.match(BUDGET_TIMESTAMP_RE);
  if (!match || !isValidBudgetDate(match[1])) return false;
  const [, , hour, minute, second, offsetHour, offsetMinute] = match;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return false;
  if (offsetHour !== undefined && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

export function isValidBudgetTimestamp(value, nowMs = Date.now()) {
  if (!isLexicallyValidBudgetTimestamp(value)) return false;
  if (!Number.isFinite(nowMs)) return false;
  const maximumMicros = BigInt(Math.trunc(nowMs + BUDGET_MAX_FUTURE_CLOCK_SKEW_MS)) * 1000n;
  return isoTimestampMicroseconds(value) <= maximumMicros;
}

const isValidTimestamp = isValidBudgetTimestamp;

function isNullableStableId(value) {
  return value === null || (typeof value === "string" && Boolean(value) && value === value.trim());
}

function validateOptionalTextFields(issues, record, fields, path, { nullable = false } = {}) {
  for (const field of fields) {
    if (record[field] === undefined || (nullable && record[field] === null)) continue;
    if (typeof record[field] !== "string") {
      issue(issues, "text_field", `${path}.${field}`, `${field} must be text`);
    }
  }
}

function validateOptionalTimestampFields(issues, record, fields, path) {
  for (const field of fields) {
    if (record[field] === undefined || record[field] === "") continue;
    if (!isValidTimestamp(record[field])) {
      issue(issues, "timestamp_field", `${path}.${field}`, `${field} must be an ISO timestamp`);
    }
  }
}

function validateOptionalCountFields(issues, record, fields, path) {
  for (const field of fields) {
    if (record[field] === undefined) continue;
    if (!Number.isInteger(record[field]) || record[field] < 0) {
      issue(issues, "count_field", `${path}.${field}`, `${field} must be a non-negative integer`);
    }
  }
}

function validateTimestampMap(issues, value, path) {
  if (!isPlainObject(value)) {
    issue(issues, "timestamp_map", path, "Timestamp metadata must be an object");
    return;
  }
  for (const [key, timestamp] of Object.entries(value)) {
    if (!key || !isValidTimestamp(timestamp)) {
      issue(issues, "timestamp_value", `${path}.${key}`, "Timestamp metadata is invalid");
    }
  }
}

function validateIdentityMap(issues, value, path) {
  if (!isPlainObject(value)) {
    issue(issues, "identity_map", path, "Financial identity metadata must be an object");
    return;
  }
  for (const [name, itemId] of Object.entries(value)) {
    if (!name.trim() || !isNullableStableId(itemId)) {
      issue(issues, "identity_value", `${path}.${name}`, "Financial identity metadata is invalid");
    }
  }
}

function validateFinancialReference(issues, label, itemId, path, liveItemsByName) {
  if (itemId !== null && itemId !== undefined && (typeof label !== "string" || !label.trim())) {
    issue(issues, "financial_reference", path, "A referenced item identity requires a label");
    return;
  }
  const liveItem = typeof label === "string" ? liveItemsByName.get(label.trim()) : null;
  if (liveItem && itemId !== liveItem.id) {
    issue(
      issues,
      "financial_reference_collision",
      path,
      "A live item label must reference that item's stable identity"
    );
  }
}

function validateFxCaches(issues, value) {
  for (const [pair, entry] of Object.entries(value.fxRates || {})) {
    if (!/^[A-Z]{3}\/[A-Z]{3}$/.test(pair)) {
      issue(issues, "fx_pair", `fxRates.${pair}`, "FX pair must contain two currency codes");
      continue;
    }
    const rate = isPlainObject(entry) ? entry.rate : entry;
    if (!Number.isFinite(rate) || rate <= 0) {
      issue(issues, "fx_rate", `fxRates.${pair}`, "FX rate must be a positive finite number");
    }
    if (isPlainObject(entry)) {
      if (entry.date !== undefined && entry.date !== null && !isValidBudgetDate(entry.date)) {
        issue(issues, "fx_date", `fxRates.${pair}.date`, "FX observation date is invalid");
      }
      validateOptionalTimestampFields(issues, entry, ["fetchedAt", "updatedAt"], `fxRates.${pair}`);
      if (entry.provisional !== undefined && typeof entry.provisional !== "boolean") {
        issue(
          issues,
          "fx_provisional",
          `fxRates.${pair}.provisional`,
          "FX provisional flag is invalid"
        );
      }
    }
  }
  for (const [pair, entries] of Object.entries(value.fxRatesByDate || {})) {
    if (!/^[A-Z]{3}\/[A-Z]{3}$/.test(pair) || !isPlainObject(entries)) {
      issue(issues, "dated_fx_pair", `fxRatesByDate.${pair}`, "Dated FX pair is invalid");
      continue;
    }
    for (const [requestedDate, entry] of Object.entries(entries)) {
      const entryPath = `fxRatesByDate.${pair}.${requestedDate}`;
      if (!isValidBudgetDate(requestedDate) || !isPlainObject(entry)) {
        issue(issues, "dated_fx_entry", entryPath, "Dated FX entry is invalid");
        continue;
      }
      if (!Number.isFinite(entry.rate) || entry.rate <= 0) {
        issue(issues, "dated_fx_rate", `${entryPath}.rate`, "Dated FX rate must be positive");
      }
      if (entry.date !== null && entry.date !== undefined && !isValidBudgetDate(entry.date)) {
        issue(issues, "dated_fx_date", `${entryPath}.date`, "FX observation date is invalid");
      } else if (entry.date && entry.date > requestedDate) {
        issue(
          issues,
          "dated_fx_provenance",
          `${entryPath}.date`,
          "FX observation date cannot follow its requested as-of date"
        );
      }
      if (entry.fetchedAt !== undefined && !isValidTimestamp(entry.fetchedAt)) {
        issue(issues, "dated_fx_fetched_at", `${entryPath}.fetchedAt`, "FX fetch time is invalid");
      }
      if (entry.updatedAt !== undefined && !isValidTimestamp(entry.updatedAt)) {
        issue(issues, "dated_fx_updated_at", `${entryPath}.updatedAt`, "FX update time is invalid");
      }
      const fetchedDate =
        typeof entry.fetchedAt === "string" && isLexicallyValidBudgetTimestamp(entry.fetchedAt)
          ? new Date(entry.fetchedAt).toISOString().slice(0, 10)
          : null;
      if (
        entry.provisional === false &&
        ((fetchedDate && fetchedDate < requestedDate) ||
          (!fetchedDate && entry.date && entry.date < requestedDate) ||
          (!fetchedDate && !entry.date))
      ) {
        issue(
          issues,
          "dated_fx_provisional_coherence",
          `${entryPath}.provisional`,
          "FX finality requires acquisition on or after its requested date"
        );
      }
      if (entry.provisional !== undefined && typeof entry.provisional !== "boolean") {
        issue(
          issues,
          "dated_fx_provisional",
          `${entryPath}.provisional`,
          "FX provisional flag is invalid"
        );
      }
    }
  }
}

export function budgetIncomingWins(current, incoming, currentTs = 0, incomingTs = 0) {
  if (incomingTs > currentTs) return true;
  if (incomingTs < currentTs) return false;
  return budgetMergeTieKey(incoming) >= budgetMergeTieKey(current);
}

function visitBudgetStructureNodes(value, visit) {
  for (const yearData of Object.values(value?.years || {})) {
    for (const group of yearData?.groups || []) {
      if (!isPlainObject(group)) continue;
      visit(group);
      for (const category of group.categories || []) {
        if (!isPlainObject(category)) continue;
        visit(category);
        for (const item of category.items || []) {
          if (isPlainObject(item)) visit(item);
        }
      }
    }
  }
}

export function migrateBudgetStructureTagIdentities(value) {
  if (!isPlainObject(value) || !Array.isArray(value.availableTags)) return value;
  const hadTagIds = isPlainObject(value.availableTagIds);
  const priorIds = hadTagIds ? value.availableTagIds : {};
  const liveIds = Object.fromEntries(
    value.availableTags.map((tag) => [
      tag,
      typeof getRecordValue(priorIds, tag) === "string" && getRecordValue(priorIds, tag).trim()
        ? getRecordValue(priorIds, tag)
        : makeLegacyBudgetId("structure-tag", tag),
    ])
  );
  if (hadTagIds || value.availableTags.length > 0) value.availableTagIds = liveIds;
  visitBudgetStructureNodes(value, (node) => {
    if (!Array.isArray(node.tags)) return;
    const hadRefs = isPlainObject(node.tagRefs);
    const priorRefs = hadRefs ? node.tagRefs : {};
    node.tagRefs = Object.fromEntries(
      node.tags.map((tag) => {
        const existing = getRecordValue(priorRefs, tag);
        return [
          tag,
          typeof existing === "string" && existing.trim()
            ? existing
            : getRecordValue(liveIds, tag) || makeLegacyBudgetId("structure-tag-orphan", tag),
        ];
      })
    );
  });
  return value;
}

export function reconcileBudgetStructureTagIdentities(value) {
  const next = migrateBudgetStructureTagIdentities(clone(value));
  if (!isPlainObject(next)) return next;
  const liveTags = new Set(next.availableTags || []);
  const liveIds = next.availableTagIds || {};
  visitBudgetStructureNodes(next, (node) => {
    if (!Array.isArray(node.tags)) return;
    const refs = isPlainObject(node.tagRefs) ? node.tagRefs : {};
    node.tags = node.tags.filter(
      (tag) =>
        liveTags.has(tag) &&
        getRecordValue(liveIds, tag) &&
        getRecordValue(refs, tag) === getRecordValue(liveIds, tag)
    );
    node.tagRefs = Object.fromEntries(node.tags.map((tag) => [tag, getRecordValue(liveIds, tag)]));
  });
  return next;
}

export function mergeBudgetAvailableTagState(current, incoming, currentTs = 0, incomingTs = 0) {
  const normalize = (value) =>
    migrateBudgetStructureTagIdentities({
      availableTags: clone(value?.availableTags || []),
      availableTagIds: clone(value?.availableTagIds || {}),
      years: {},
    });
  const currentState = normalize(current);
  const incomingState = normalize(incoming);
  const winner = budgetIncomingWins(currentState, incomingState, currentTs, incomingTs)
    ? incomingState
    : currentState;
  return {
    availableTags: winner.availableTags,
    availableTagIds: winner.availableTagIds || {},
  };
}

function issue(issues, code, path, message, repairable = false) {
  issues.push({ code, path, message, repairable });
}

function recordStableId(issues, seen, id, path, kind, allowMissing) {
  if (typeof id !== "string" || !id.trim()) {
    if (!allowMissing) {
      issue(issues, `${kind}_id`, `${path}.id`, `${kind} requires a non-empty stable ID`);
    }
    return;
  }
  if (id !== id.trim()) {
    issue(issues, `${kind}_id`, `${path}.id`, `${kind} stable ID cannot contain outer whitespace`);
    return;
  }
  const normalized = id.trim();
  if (seen.has(normalized)) {
    issue(
      issues,
      `duplicate_${kind}_id`,
      `${path}.id`,
      `${kind} ID duplicates ${seen.get(normalized)}`
    );
    return;
  }
  seen.set(normalized, `${path}.id`);
}

export function validateBudgetConfig(value, { allowLegacy = true } = {}) {
  const issues = [];
  if (!isPlainObject(value)) {
    issue(issues, "root_type", "budget", "Budget must be an object");
    return issues;
  }
  issues.push(...budgetCatalogMetadataIssues(value));
  validateBudgetLibrary(issues, value);
  issues.push(...budgetDeletionCausalityIssues(value, isValidBudgetTimestamp));
  if (
    value.schemaVersion !== undefined &&
    (!Number.isInteger(value.schemaVersion) || value.schemaVersion > BUDGET_SCHEMA_VERSION)
  ) {
    issue(issues, "schema_version", "schemaVersion", "Unsupported Budget schema version");
  } else if (!allowLegacy && value.schemaVersion !== BUDGET_SCHEMA_VERSION) {
    issue(issues, "schema_version", "schemaVersion", "Budget schema version is required");
  }
  if (typeof value.baseCurrency !== "string" || !/^[A-Z]{3}$/.test(value.baseCurrency)) {
    issue(issues, "base_currency", "baseCurrency", "Base currency must be a three-letter code");
  }
  if (
    (Object.hasOwn(value, "replacementId") || Object.hasOwn(value, "replacementCreatedAt")) &&
    (typeof value.replacementId !== "string" ||
      !value.replacementId ||
      value.replacementId !== value.replacementId.trim() ||
      !isValidTimestamp(value.replacementCreatedAt))
  ) {
    issue(
      issues,
      "replacement_identity",
      "replacementId",
      "Budget replacement requires a stable ID and valid creation time"
    );
  }
  if (!Number.isInteger(value.decimals) || value.decimals < 0 || value.decimals > 2) {
    issue(issues, "decimals", "decimals", "Decimal places must be 0, 1, or 2");
  }
  if (
    !Array.isArray(value.availableTags) ||
    value.availableTags.some((tag) => typeof tag !== "string" || !tag.trim())
  ) {
    issue(issues, "available_tags", "availableTags", "Available tags must be non-empty strings");
  }
  const availableTagIds = isPlainObject(value.availableTagIds) ? value.availableTagIds : null;
  if (value.availableTagIds !== undefined) {
    if (
      !availableTagIds ||
      Object.entries(availableTagIds).some(
        ([tag, id]) =>
          !value.availableTags?.includes(tag) ||
          typeof id !== "string" ||
          !id.trim() ||
          id !== id.trim()
      ) ||
      value.availableTags?.some((tag) => !getRecordValue(availableTagIds, tag))
    ) {
      issue(
        issues,
        "available_tag_identity",
        "availableTagIds",
        "Available tag identities must match the live vocabulary"
      );
    }
  }
  const validateStructureTagRefs = (node, path) => {
    if (node.tagRefs === undefined) return;
    if (
      !isPlainObject(node.tagRefs) ||
      Object.entries(node.tagRefs).some(
        ([tag, id]) =>
          !node.tags?.includes(tag) ||
          typeof id !== "string" ||
          !id.trim() ||
          id !== id.trim() ||
          (value.availableTags?.includes(tag) && getRecordValue(availableTagIds, tag) !== id)
      ) ||
      node.tags?.some((tag) => !getRecordValue(node.tagRefs, tag))
    ) {
      issue(
        issues,
        "structure_tag_reference",
        `${path}.tagRefs`,
        "Structure tag references must match the live vocabulary generation"
      );
    }
  };
  if (!isPlainObject(value.fxRates) || !isPlainObject(value.fxRatesByDate)) {
    issue(issues, "fx_shape", "fxRates", "FX caches must be objects");
  } else {
    validateFxCaches(issues, value);
  }
  if (!isPlainObject(value.imports) || !Array.isArray(value.imports.appliedHashes)) {
    issue(issues, "imports_shape", "imports", "Import state must contain an applied-hash array");
  } else if (value.imports.appliedHashes.some((hash) => typeof hash !== "string" || !hash.trim())) {
    issue(issues, "imports_hash", "imports.appliedHashes", "Applied hashes must be text");
  }
  if (!Array.isArray(value.importRules)) {
    issue(issues, "import_rules", "importRules", "Import rules must be an array");
  } else {
    for (const [index, rule] of value.importRules.entries()) {
      const path = `importRules.${index}`;
      if (
        !isPlainObject(rule) ||
        typeof rule.id !== "string" ||
        !rule.id.trim() ||
        rule.action !== "suppress_auto_tag" ||
        !isPlainObject(rule.match) ||
        typeof rule.match.merchant !== "string" ||
        !rule.match.merchant.trim()
      ) {
        issue(issues, "import_rule_shape", path, "Import rule is invalid");
        continue;
      }
      validateOptionalTextFields(issues, rule, ["reason"], path);
      validateOptionalTextFields(
        issues,
        rule.match,
        ["bank", "currency", "direction"],
        `${path}.match`
      );
      validateOptionalTimestampFields(issues, rule, ["createdAt", "updatedAt"], path);
    }
  }
  if (!isPlainObject(value.yearTombstones)) {
    issue(issues, "year_tombstones", "yearTombstones", "Year tombstones must be an object");
  } else {
    validateTimestampMap(issues, value.yearTombstones, "yearTombstones");
  }
  if (!Array.isArray(value.tagHealthWarnings)) {
    issue(issues, "tag_health", "tagHealthWarnings", "Tag health warnings must be an array");
  } else if (
    value.tagHealthWarnings.some(
      (warning) =>
        !isPlainObject(warning) ||
        typeof warning.id !== "string" ||
        !warning.id.trim() ||
        typeof warning.code !== "string" ||
        !warning.code.trim() ||
        typeof warning.message !== "string" ||
        !warning.message.trim() ||
        (warning.year !== undefined && !Number.isInteger(warning.year)) ||
        (warning.month !== undefined &&
          (!Number.isInteger(warning.month) || warning.month < 1 || warning.month > 12)) ||
        ["legacyTag", "targetItem"].some(
          (field) => warning[field] !== undefined && typeof warning[field] !== "string"
        ) ||
        ["transactionAmount", "manualAmount"].some(
          (field) => warning[field] !== undefined && !Number.isFinite(warning[field])
        )
    )
  ) {
    issue(issues, "tag_health_entry", "tagHealthWarnings", "Tag health warning is invalid");
  }
  if (value._mergeMeta !== undefined) {
    if (!isPlainObject(value._mergeMeta)) {
      issue(issues, "merge_meta", "_mergeMeta", "Merge metadata must be an object");
    } else {
      validateTimestampMap(issues, value._mergeMeta.topLevel || {}, "_mergeMeta.topLevel");
      if (!isPlainObject(value._mergeMeta.years || {})) {
        issue(issues, "merge_meta_years", "_mergeMeta.years", "Year merge metadata is invalid");
      } else {
        for (const [year, metadata] of Object.entries(value._mergeMeta.years || {})) {
          if (!isPlainObject(metadata)) {
            issue(
              issues,
              "merge_meta_year",
              `_mergeMeta.years.${year}`,
              "Year merge metadata is invalid"
            );
            continue;
          }
          if (metadata.__year !== undefined && !isValidTimestamp(metadata.__year)) {
            issue(
              issues,
              "merge_meta_year_timestamp",
              `_mergeMeta.years.${year}.__year`,
              "Year merge time is invalid"
            );
          }
          validateTimestampMap(issues, metadata.months || {}, `_mergeMeta.years.${year}.months`);
        }
      }
    }
  }
  if (!isPlainObject(value.years)) {
    issue(issues, "years_type", "years", "Years must be an object");
    return issues;
  }

  const allowMissingIds =
    allowLegacy &&
    (value.schemaVersion === undefined || value.schemaVersion < BUDGET_SCHEMA_VERSION);
  const exactV2 = value.schemaVersion === BUDGET_SCHEMA_VERSION;
  const transactionIds = new Map();
  const importBatchIds = new Map();

  for (const [year, yearData] of Object.entries(value.years)) {
    const yearPath = `years.${year}`;
    if (!/^\d{4}$/.test(year) || !isPlainObject(yearData)) {
      issue(issues, "year_shape", yearPath, "Year keys must identify object records");
      continue;
    }
    const hasIncarnationId = Object.prototype.hasOwnProperty.call(yearData, "incarnationId");
    const hasIncarnationCreatedAt = Object.prototype.hasOwnProperty.call(
      yearData,
      "incarnationCreatedAt"
    );
    if (hasIncarnationId !== hasIncarnationCreatedAt) {
      issue(
        issues,
        "year_incarnation",
        yearPath,
        "Year incarnation identity and creation time must be declared together"
      );
    } else if (
      hasIncarnationId &&
      (typeof yearData.incarnationId !== "string" ||
        !yearData.incarnationId ||
        yearData.incarnationId !== yearData.incarnationId.trim() ||
        !isValidTimestamp(yearData.incarnationCreatedAt))
    ) {
      issue(issues, "year_incarnation", yearPath, "Year incarnation metadata is invalid");
    }
    if (yearData.type !== "dynamic" && yearData.type !== "static") {
      issue(issues, "year_type", `${yearPath}.type`, "Year type must be dynamic or static");
    }
    if (
      exactV2 &&
      yearData.type === "static" &&
      Object.prototype.hasOwnProperty.call(yearData, "months")
    ) {
      issue(
        issues,
        "year_financial_container",
        `${yearPath}.months`,
        "Static years cannot declare the dynamic months container"
      );
    }
    if (exactV2 && yearData.type === "dynamic") {
      for (const field of ["values", "valueItemIds", "staticValueMeta"]) {
        if (!Object.prototype.hasOwnProperty.call(yearData, field)) continue;
        issue(
          issues,
          "year_financial_container",
          `${yearPath}.${field}`,
          "Dynamic years cannot declare a static financial container"
        );
      }
    }
    if (!Array.isArray(yearData.groups)) {
      issue(issues, "groups_type", `${yearPath}.groups`, "Groups must be an array");
      continue;
    }
    const itemNames = new Map();
    const liveItemsByName = new Map();
    const liveItemTypesById = new Map();
    const schemaIds = new Map();
    for (const [groupIndex, group] of yearData.groups.entries()) {
      const groupPath = `${yearPath}.groups.${groupIndex}`;
      if (!isPlainObject(group) || !Array.isArray(group.categories)) {
        issue(issues, "group_shape", groupPath, "Group categories must be an array");
        continue;
      }
      recordStableId(issues, schemaIds, group.id, groupPath, "schema", allowMissingIds);
      if (group.order !== undefined && !Number.isFinite(group.order)) {
        issue(issues, "schema_order", `${groupPath}.order`, "Group order must be finite");
      }
      if (
        (exactV2 && !isValidTimestamp(group.updatedAt)) ||
        (!exactV2 && group.updatedAt !== undefined && !isValidTimestamp(group.updatedAt))
      ) {
        issue(issues, "schema_timestamp", `${groupPath}.updatedAt`, "Group time is invalid");
      }
      if (typeof group.name !== "string" || !group.name.trim()) {
        issue(issues, "group_name", `${groupPath}.name`, "Group requires a non-empty name", true);
      }
      if (
        group.tags !== undefined &&
        (!Array.isArray(group.tags) || group.tags.some((tag) => typeof tag !== "string"))
      ) {
        issue(issues, "group_tags", `${groupPath}.tags`, "Group tags must be text");
      }
      validateStructureTagRefs(group, groupPath);
      if (!BUDGET_GROUP_TYPES.has(group.type)) {
        issue(
          issues,
          "group_type",
          `${groupPath}.type`,
          "Choose whether this group is income, expense, or discretionary",
          true
        );
      }
      for (const [categoryIndex, category] of group.categories.entries()) {
        const categoryPath = `${groupPath}.categories.${categoryIndex}`;
        if (!isPlainObject(category) || !Array.isArray(category.items)) {
          issue(issues, "category_shape", categoryPath, "Category items must be an array");
          continue;
        }
        recordStableId(issues, schemaIds, category.id, categoryPath, "schema", allowMissingIds);
        if (category.order !== undefined && !Number.isFinite(category.order)) {
          issue(issues, "schema_order", `${categoryPath}.order`, "Category order must be finite");
        }
        if (
          (exactV2 && !isValidTimestamp(category.updatedAt)) ||
          (!exactV2 && category.updatedAt !== undefined && !isValidTimestamp(category.updatedAt))
        ) {
          issue(
            issues,
            "schema_timestamp",
            `${categoryPath}.updatedAt`,
            "Category time is invalid"
          );
        }
        if (typeof category.name !== "string" || !category.name.trim()) {
          issue(
            issues,
            "category_name",
            `${categoryPath}.name`,
            "Category requires a non-empty name",
            true
          );
        }
        if (
          category.tags !== undefined &&
          (!Array.isArray(category.tags) || category.tags.some((tag) => typeof tag !== "string"))
        ) {
          issue(issues, "category_tags", `${categoryPath}.tags`, "Category tags must be text");
        }
        validateStructureTagRefs(category, categoryPath);
        for (const [itemIndex, item] of category.items.entries()) {
          const itemPath = `${categoryPath}.items.${itemIndex}`;
          if (!isPlainObject(item) || typeof item.name !== "string" || !item.name.trim()) {
            issue(issues, "item_shape", itemPath, "Items require a non-empty name", true);
            continue;
          }
          recordStableId(issues, schemaIds, item.id, itemPath, "schema", allowMissingIds);
          if (item.order !== undefined && !Number.isFinite(item.order)) {
            issue(issues, "schema_order", `${itemPath}.order`, "Item order must be finite");
          }
          if (
            (exactV2 && !isValidTimestamp(item.updatedAt)) ||
            (!exactV2 && item.updatedAt !== undefined && !isValidTimestamp(item.updatedAt))
          ) {
            issue(issues, "schema_timestamp", `${itemPath}.updatedAt`, "Item time is invalid");
          }
          if (
            item.tags !== undefined &&
            (!Array.isArray(item.tags) || item.tags.some((tag) => typeof tag !== "string"))
          ) {
            issue(issues, "item_tags", `${itemPath}.tags`, "Item tags must be text");
          }
          validateStructureTagRefs(item, itemPath);
          const normalized = item.name.trim();
          if (itemNames.has(normalized)) {
            issue(
              issues,
              "duplicate_item_name",
              `${itemPath}.name`,
              `Item name duplicates ${itemNames.get(normalized)}`,
              true
            );
          } else {
            itemNames.set(normalized, `${itemPath}.name`);
            liveItemsByName.set(normalized, item);
            liveItemTypesById.set(item.id, group.type);
          }
        }
      }
    }

    if (yearData.type === "static") {
      if (!isPlainObject(yearData.values)) {
        issue(issues, "values_type", `${yearPath}.values`, "Static values must be an object");
      } else {
        for (const [name, values] of Object.entries(yearData.values)) {
          if (
            !Array.isArray(values) ||
            values.length !== 12 ||
            values.some((v) => !Number.isFinite(v))
          ) {
            issue(
              issues,
              "static_values",
              `${yearPath}.values.${name}`,
              "Static item values must contain twelve finite numbers"
            );
            continue;
          }
          const itemId = getRecordValue(yearData.valueItemIds, name);
          const groupType =
            liveItemTypesById.get(itemId) || liveItemTypesById.get(liveItemsByName.get(name)?.id);
          if (
            (groupType === "income" && values.some((value) => value < 0)) ||
            ((groupType === "expense" || groupType === "discretionary") &&
              values.some((value) => value > 0))
          ) {
            issue(
              issues,
              "static_value_sign",
              `${yearPath}.values.${name}`,
              "Static values must use the sign required by their live group type"
            );
          }
        }
      }
      if (exactV2 && !isPlainObject(yearData.valueItemIds)) {
        issue(
          issues,
          "financial_reference_required",
          `${yearPath}.valueItemIds`,
          "Declared v2 static values require explicit stable item references"
        );
      }
      if (yearData.valueItemIds !== undefined) {
        validateIdentityMap(issues, yearData.valueItemIds, `${yearPath}.valueItemIds`);
        if (isPlainObject(yearData.valueItemIds)) {
          for (const name of Object.keys(yearData.values || {})) {
            if (!Object.prototype.hasOwnProperty.call(yearData.valueItemIds, name)) {
              if (exactV2) {
                issue(
                  issues,
                  "financial_reference_required",
                  `${yearPath}.valueItemIds.${name}`,
                  "Declared v2 static values require an explicit stable item reference"
                );
              }
              continue;
            }
            validateFinancialReference(
              issues,
              name,
              getRecordValue(yearData.valueItemIds, name),
              `${yearPath}.valueItemIds.${name}`,
              liveItemsByName
            );
          }
        }
      }
      if (exactV2 && !isPlainObject(yearData.staticValueMeta)) {
        issue(
          issues,
          "static_value_meta",
          `${yearPath}.staticValueMeta`,
          "Declared v2 static values require per-cell record clocks"
        );
      }
      if (yearData.staticValueMeta !== undefined) {
        if (!isPlainObject(yearData.staticValueMeta)) {
          issue(
            issues,
            "static_value_meta",
            `${yearPath}.staticValueMeta`,
            "Static metadata is invalid"
          );
        } else {
          for (const name of Object.keys(yearData.values || {})) {
            if (!Object.prototype.hasOwnProperty.call(yearData.staticValueMeta, name) && exactV2) {
              issue(
                issues,
                "static_value_meta",
                `${yearPath}.staticValueMeta.${name}`,
                "Declared v2 static values require per-cell record clocks"
              );
            }
          }
          for (const [name, timestamps] of Object.entries(yearData.staticValueMeta)) {
            if (
              !Array.isArray(timestamps) ||
              timestamps.length !== 12 ||
              timestamps.some((timestamp) => timestamp !== null && !isValidTimestamp(timestamp)) ||
              (exactV2 &&
                (getRecordValue(yearData.values, name) || []).some(
                  (value, month) => value !== 0 && !isValidTimestamp(timestamps[month])
                ))
            ) {
              issue(
                issues,
                "static_value_meta",
                `${yearPath}.staticValueMeta.${name}`,
                "Static metadata must contain twelve timestamps or nulls"
              );
            }
          }
        }
      }
      if (exactV2) {
        const staticLabels = new Set([
          ...Object.keys(yearData.values || {}),
          ...Object.keys(yearData.valueItemIds || {}),
          ...Object.keys(yearData.staticValueMeta || {}),
        ]);
        for (const name of staticLabels) {
          if (
            !Object.prototype.hasOwnProperty.call(yearData.values || {}, name) ||
            !Object.prototype.hasOwnProperty.call(yearData.valueItemIds || {}, name) ||
            !Object.prototype.hasOwnProperty.call(yearData.staticValueMeta || {}, name)
          ) {
            issue(
              issues,
              "static_value_namespace",
              `${yearPath}.values.${name}`,
              "Declared v2 static values, identities, and record clocks must own the same labels"
            );
          }
        }
      }
      if (yearData.schemaTombstones !== undefined) {
        validateTimestampMap(issues, yearData.schemaTombstones, `${yearPath}.schemaTombstones`);
      }
      continue;
    }

    if (!isPlainObject(yearData.months)) {
      issue(issues, "months_type", `${yearPath}.months`, "Months must be an object");
      continue;
    }
    for (const [month, monthData] of Object.entries(yearData.months)) {
      const monthPath = `${yearPath}.months.${month}`;
      if (!/^(?:[1-9]|1[0-2])$/.test(month) || !isPlainObject(monthData)) {
        issue(issues, "month_shape", monthPath, "Month keys must be 1 through 12");
        continue;
      }
      if (!Array.isArray(monthData.transactions) || !isPlainObject(monthData.manualEntries)) {
        issue(
          issues,
          "month_content",
          monthPath,
          "Month transactions and manual entries are invalid"
        );
        continue;
      }
      if (exactV2 && !isPlainObject(monthData.manualEntryItemIds)) {
        issue(
          issues,
          "financial_reference_required",
          `${monthPath}.manualEntryItemIds`,
          "Declared v2 manual values require explicit stable item references"
        );
      }
      if (monthData.manualEntryItemIds !== undefined) {
        validateIdentityMap(
          issues,
          monthData.manualEntryItemIds,
          `${monthPath}.manualEntryItemIds`
        );
        if (isPlainObject(monthData.manualEntryItemIds)) {
          for (const name of Object.keys(monthData.manualEntries || {})) {
            if (!Object.prototype.hasOwnProperty.call(monthData.manualEntryItemIds, name)) {
              if (exactV2) {
                issue(
                  issues,
                  "financial_reference_required",
                  `${monthPath}.manualEntryItemIds.${name}`,
                  "Declared v2 manual values require an explicit stable item reference"
                );
              }
              continue;
            }
            validateFinancialReference(
              issues,
              name,
              getRecordValue(monthData.manualEntryItemIds, name),
              `${monthPath}.manualEntryItemIds.${name}`,
              liveItemsByName
            );
          }
        }
      }
      if (exactV2 && !isPlainObject(monthData.manualEntryMeta)) {
        issue(
          issues,
          "manual_entry_meta",
          `${monthPath}.manualEntryMeta`,
          "Declared v2 manual values require record clocks"
        );
      } else if (
        monthData.manualEntryMeta !== undefined &&
        !isPlainObject(monthData.manualEntryMeta)
      ) {
        issue(
          issues,
          "manual_entry_meta",
          `${monthPath}.manualEntryMeta`,
          "Manual metadata is invalid"
        );
      } else {
        if (exactV2) {
          for (const name of Object.keys(monthData.manualEntries || {})) {
            const metadata = getRecordValue(monthData.manualEntryMeta, name);
            if (!isPlainObject(metadata) || !isValidTimestamp(metadata.updatedAt)) {
              issue(
                issues,
                "manual_entry_meta",
                `${monthPath}.manualEntryMeta.${name}`,
                "Declared v2 manual values require an update clock"
              );
            }
          }
        }
        for (const [name, metadata] of Object.entries(monthData.manualEntryMeta || {})) {
          const hasUpdatedAt = Object.prototype.hasOwnProperty.call(metadata || {}, "updatedAt");
          const hasDeletedAt = Object.prototype.hasOwnProperty.call(metadata || {}, "deletedAt");
          if (
            !isPlainObject(metadata) ||
            (metadata.updatedAt !== undefined && !isValidTimestamp(metadata.updatedAt)) ||
            (metadata.deletedAt !== undefined && !isValidTimestamp(metadata.deletedAt)) ||
            (exactV2 && hasUpdatedAt === hasDeletedAt)
          ) {
            issue(
              issues,
              "manual_entry_meta",
              `${monthPath}.manualEntryMeta.${name}`,
              "Manual metadata is invalid"
            );
          }
        }
        if (exactV2) {
          const manualLabels = new Set([
            ...Object.keys(monthData.manualEntries || {}),
            ...Object.keys(monthData.manualEntryItemIds || {}),
            ...Object.keys(monthData.manualEntryMeta || {}),
          ]);
          for (const name of manualLabels) {
            const metadata = getRecordValue(monthData.manualEntryMeta, name);
            const hasValue = Object.prototype.hasOwnProperty.call(
              monthData.manualEntries || {},
              name
            );
            const hasIdentity = Object.prototype.hasOwnProperty.call(
              monthData.manualEntryItemIds || {},
              name
            );
            const ownsUpdate =
              isPlainObject(metadata) &&
              Object.prototype.hasOwnProperty.call(metadata, "updatedAt") &&
              !Object.prototype.hasOwnProperty.call(metadata, "deletedAt") &&
              hasValue;
            const ownsDeletion =
              isPlainObject(metadata) &&
              Object.prototype.hasOwnProperty.call(metadata, "deletedAt") &&
              !Object.prototype.hasOwnProperty.call(metadata, "updatedAt") &&
              !hasValue;
            if (!hasIdentity || (!ownsUpdate && !ownsDeletion)) {
              issue(
                issues,
                "manual_entry_namespace",
                `${monthPath}.manualEntries.${name}`,
                "Declared v2 manual values require one matching identity and update/delete lifecycle"
              );
            }
          }
        }
      }
      for (const [index, tx] of monthData.transactions.entries()) {
        const txPath = `${monthPath}.transactions.${index}`;
        if (!isPlainObject(tx) || !Number.isFinite(tx.amount)) {
          issue(issues, "transaction_shape", txPath, "Transaction amount must be finite");
          continue;
        }
        recordStableId(issues, transactionIds, tx.id, txPath, "transaction", allowMissingIds);
        if (!isValidBudgetTransactionReview(tx)) {
          issue(
            issues,
            "transaction_review",
            txPath,
            "Transaction source or household share is invalid"
          );
        }
        if (
          tx.householdShareIntent !== undefined &&
          (!isValidTimestamp(tx.householdShareIntent?.updatedAt) ||
            timestampMs(tx.householdShareIntent?.updatedAt) >
              timestampMs(tx.updatedAt || tx.updated_at || tx.last_modified_at || tx.created))
        ) {
          issue(
            issues,
            "transaction_review",
            txPath,
            "Transaction household share intent clock is invalid"
          );
        }
        if (typeof tx.currency !== "string" || !/^[A-Z]{3}$/.test(tx.currency)) {
          issue(
            issues,
            "transaction_currency",
            `${txPath}.currency`,
            "Transaction currency must be a three-letter code"
          );
        }
        if (tx.tag !== null && tx.tag !== undefined && typeof tx.tag !== "string") {
          issue(issues, "transaction_tag", `${txPath}.tag`, "Transaction tag must be text or null");
        }
        if (
          tx.tagItemId !== undefined &&
          tx.tagItemId !== null &&
          (typeof tx.tagItemId !== "string" ||
            !tx.tagItemId ||
            tx.tagItemId !== tx.tagItemId.trim())
        ) {
          issue(
            issues,
            "transaction_tag_item_id",
            `${txPath}.tagItemId`,
            "Transaction item identity must be non-empty text or null"
          );
        }
        if (!Object.prototype.hasOwnProperty.call(tx, "tagItemId") && exactV2) {
          issue(
            issues,
            "financial_reference_required",
            `${txPath}.tagItemId`,
            "Declared v2 transactions require an explicit stable item reference"
          );
        } else if (Object.prototype.hasOwnProperty.call(tx, "tagItemId")) {
          validateFinancialReference(
            issues,
            tx.tag,
            tx.tagItemId,
            `${txPath}.tagItemId`,
            liveItemsByName
          );
        }
        if (!isValidBudgetDate(tx.date)) {
          issue(issues, "transaction_date", `${txPath}.date`, "Transaction date is invalid");
        }
        validateOptionalTextFields(
          issues,
          tx,
          ["payee", "description", "bank", "account", "category", "note", "importFingerprint"],
          txPath,
          { nullable: true }
        );
        for (const field of ["importBatchId", "sourceImportBatchId"]) {
          if (tx[field] !== undefined && !isNullableStableId(tx[field])) {
            issue(
              issues,
              "transaction_identity",
              `${txPath}.${field}`,
              "Transaction identity is invalid"
            );
          }
        }
        if (
          tx.movedFromPeriod !== undefined &&
          (typeof tx.movedFromPeriod !== "string" ||
            !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(tx.movedFromPeriod))
        ) {
          issue(
            issues,
            "transaction_move_period",
            `${txPath}.movedFromPeriod`,
            "Move period is invalid"
          );
        }
        validateOptionalTimestampFields(
          issues,
          tx,
          ["created", "updatedAt", "updated_at", "last_modified_at"],
          txPath
        );
        if (exactV2 && !isValidTimestamp(tx.updatedAt)) {
          issue(
            issues,
            "transaction_timestamp",
            `${txPath}.updatedAt`,
            "Declared v2 transactions require an update clock"
          );
        }
        if (
          isValidBudgetDate(tx.date) &&
          (Number(tx.date.slice(0, 4)) !== Number(year) ||
            Number(tx.date.slice(5, 7)) !== Number(month))
        ) {
          issue(
            issues,
            "transaction_period",
            `${txPath}.date`,
            "Transaction date does not match its containing period",
            true
          );
        }
      }
      if (monthData.imports !== undefined && !Array.isArray(monthData.imports)) {
        issue(issues, "imports_type", `${monthPath}.imports`, "Import batches must be an array");
      } else {
        for (const [index, batch] of (monthData.imports || []).entries()) {
          const batchPath = `${monthPath}.imports.${index}`;
          if (!isPlainObject(batch)) {
            issue(issues, "import_shape", batchPath, "Import batch must be an object");
            continue;
          }
          recordStableId(
            issues,
            importBatchIds,
            batch.id,
            batchPath,
            "import_batch",
            allowMissingIds
          );
          if (typeof batch.hash !== "string" || !batch.hash.trim()) {
            issue(issues, "import_hash", `${batchPath}.hash`, "Import batch hash is required");
          }
          validateOptionalTextFields(issues, batch, ["fileName", "bank"], batchPath);
          if (
            batch.contentHash !== undefined &&
            batch.contentHash !== null &&
            (typeof batch.contentHash !== "string" || !batch.contentHash.trim())
          ) {
            issue(
              issues,
              "import_content_hash",
              `${batchPath}.contentHash`,
              "Content hash is invalid"
            );
          }
          validateOptionalTimestampFields(
            issues,
            batch,
            ["importedAt", "lastReviewedAt"],
            batchPath
          );
          if (exactV2 && !isValidTimestamp(batch.importedAt)) {
            issue(
              issues,
              "import_timestamp",
              `${batchPath}.importedAt`,
              "Declared v2 import batches require an import clock"
            );
          }
          validateOptionalCountFields(
            issues,
            batch,
            [
              "reviewCount",
              "txCount",
              "rawTxCount",
              "skippedDuplicateCount",
              "updatedExistingCount",
            ],
            batchPath
          );
        }
      }
      for (const [name, amount] of Object.entries(monthData.manualEntries)) {
        if (!Number.isFinite(amount)) {
          issue(
            issues,
            "manual_entry",
            `${monthPath}.manualEntries.${name}`,
            "Manual entry must be finite"
          );
        }
      }
      for (const field of ["importBatchTombstones", "transactionTombstones"]) {
        if (monthData[field] !== undefined) {
          validateTimestampMap(issues, monthData[field], `${monthPath}.${field}`);
        }
      }
      if (monthData.clearedAt !== undefined && !isValidTimestamp(monthData.clearedAt)) {
        issue(issues, "month_cleared_at", `${monthPath}.clearedAt`, "Month clear time is invalid");
      }
    }
    if (yearData.schemaTombstones !== undefined) {
      validateTimestampMap(issues, yearData.schemaTombstones, `${yearPath}.schemaTombstones`);
    }
  }
  return issues;
}

function normalizeLegacyStaticSigns(yearData) {
  if (yearData?.type !== "static" || !isPlainObject(yearData.values)) return;
  const itemTypes = new Map();
  for (const group of yearData.groups || []) {
    if (!BUDGET_GROUP_TYPES.has(group?.type) || group.type === "savings") continue;
    for (const category of group.categories || []) {
      for (const item of category.items || []) {
        if (typeof item?.name === "string" && item.name.trim()) {
          itemTypes.set(item.name, group.type);
        }
      }
    }
  }
  for (const [label, values] of Object.entries(yearData.values)) {
    const groupType = itemTypes.get(label);
    if (!Array.isArray(values) || !groupType) continue;
    setRecordValue(
      yearData.values,
      label,
      values.map((value) => {
        if (!Number.isFinite(value)) return value;
        return groupType === "income" ? Math.abs(value) : -Math.abs(value);
      })
    );
  }
}

function ensureLegacyDynamicMonth(yearData, month) {
  if (!isPlainObject(yearData.months)) yearData.months = {};
  if (!isPlainObject(yearData.months[month])) yearData.months[month] = {};
  const monthData = yearData.months[month];
  if (!Array.isArray(monthData.transactions)) monthData.transactions = [];
  if (!isPlainObject(monthData.manualEntries)) monthData.manualEntries = {};
  if (!isPlainObject(monthData.manualEntryItemIds)) monthData.manualEntryItemIds = {};
  if (!isPlainObject(monthData.manualEntryMeta)) monthData.manualEntryMeta = {};
  if (!Array.isArray(monthData.imports)) monthData.imports = [];
  if (!isPlainObject(monthData.importBatchTombstones)) monthData.importBatchTombstones = {};
  if (!isPlainObject(monthData.transactionTombstones)) monthData.transactionTombstones = {};
  return monthData;
}

function relocateLegacyTransactions(value) {
  for (const [sourceYear, yearData] of Object.entries(value.years || {})) {
    if (yearData?.type !== "dynamic" || !isPlainObject(yearData.months)) continue;
    for (const [sourceMonth, monthData] of Object.entries(yearData.months)) {
      if (!isPlainObject(monthData) || !Array.isArray(monthData.transactions)) continue;
      const retained = [];
      for (const transaction of monthData.transactions) {
        if (!isPlainObject(transaction) || !isValidBudgetDate(transaction.date)) {
          retained.push(transaction);
          continue;
        }
        const targetYear = transaction.date.slice(0, 4);
        const targetMonth = String(Number(transaction.date.slice(5, 7)));
        if (targetYear === String(sourceYear) && targetMonth === String(sourceMonth)) {
          retained.push(transaction);
          continue;
        }
        if (!value.years[targetYear]) {
          value.years[targetYear] = {
            type: "dynamic",
            groups: [],
            schemaTombstones: {},
            months: {},
          };
        }
        const targetYearData = value.years[targetYear];
        if (targetYearData?.type !== "dynamic") {
          retained.push(transaction);
          continue;
        }
        ensureLegacyDynamicMonth(targetYearData, targetMonth).transactions.push(transaction);
      }
      monthData.transactions = retained;
    }
  }
}

export function canonicalizeBudgetSavingsGroups(config) {
  for (const year of Object.values(config.years || {})) {
    if (!isPlainObject(year) || !Array.isArray(year.groups)) continue;
    for (const group of year.groups) {
      if (group?.type !== "savings" || !Array.isArray(group.categories)) continue;
      const safe =
        year.type === "dynamic" ||
        (year.type === "static" &&
          isPlainObject(year.values) &&
          group.categories.every(
            (category) =>
              Array.isArray(category?.items) &&
              category.items.every((item) => {
                if (typeof item?.name !== "string") return false;
                if (!Object.hasOwn(year.values, item.name)) return true;
                const series = getRecordValue(year.values, item.name);
                return (
                  Array.isArray(series) &&
                  series.length === 12 &&
                  series.every((value) => Number.isFinite(value) && value <= 0)
                );
              })
          ));
      if (safe) {
        group.type = "expense";
        const definitions = config.catalogLibrary?.definitions;
        if (
          Array.isArray(definitions) &&
          definitions.some(
            (definition) =>
              definition?.id === group.libraryDefinitionId &&
              definition.kind === "group" &&
              definition.type === "savings"
          )
        ) {
          delete group.libraryDefinitionId;
        }
      }
    }
  }
  return config;
}

export function migrateBudgetSchema(value) {
  const next = value;
  const legacySchema =
    next.schemaVersion === undefined || next.schemaVersion < BUDGET_SCHEMA_VERSION;
  next.schemaVersion = BUDGET_SCHEMA_VERSION;
  for (const [year, yearData] of Object.entries(next.years || {})) {
    if (!isPlainObject(yearData) || !Array.isArray(yearData.groups)) continue;
    const yearMeta = next._mergeMeta?.years?.[year];
    const yearClock = isLexicallyValidBudgetTimestamp(yearMeta?.__year)
      ? yearMeta.__year
      : isLexicallyValidBudgetTimestamp(yearMeta)
        ? yearMeta
        : LEGACY_RECORD_CLOCK;
    if (!isPlainObject(yearData.schemaTombstones)) yearData.schemaTombstones = {};
    for (const [groupIndex, group] of yearData.groups.entries()) {
      if (!isPlainObject(group)) continue;
      if (legacySchema)
        group.id ||= makeLegacyBudgetId("group", year, groupIndex, group.name || "");
      if (!Number.isFinite(group.order)) group.order = groupIndex;
      if (legacySchema && group.updatedAt === undefined) group.updatedAt = yearClock;
      if (!Array.isArray(group.categories)) continue;
      for (const [categoryIndex, category] of group.categories.entries()) {
        if (!isPlainObject(category)) continue;
        if (legacySchema) {
          category.id ||= makeLegacyBudgetId(
            "category",
            year,
            group.id,
            categoryIndex,
            category.name || ""
          );
        }
        if (!Number.isFinite(category.order)) category.order = categoryIndex;
        if (legacySchema && category.updatedAt === undefined) category.updatedAt = yearClock;
        if (!Array.isArray(category.items)) continue;
        for (const [itemIndex, item] of category.items.entries()) {
          if (!isPlainObject(item)) continue;
          if (legacySchema) {
            item.id ||= makeLegacyBudgetId("item", year, category.id, itemIndex, item.name || "");
          }
          if (!Number.isFinite(item.order)) item.order = itemIndex;
          if (legacySchema && item.updatedAt === undefined) item.updatedAt = yearClock;
        }
      }
    }
    if (yearData.type === "static") {
      if (legacySchema && !isPlainObject(yearData.staticValueMeta)) yearData.staticValueMeta = {};
      for (const [name, values] of Object.entries(yearData.values || {})) {
        if (!Array.isArray(values)) continue;
        if (legacySchema && !Array.isArray(getRecordValue(yearData.staticValueMeta, name))) {
          setRecordValue(yearData.staticValueMeta, name, new Array(12).fill(yearClock));
          continue;
        }
        if (legacySchema) {
          setRecordValue(
            yearData.staticValueMeta,
            name,
            getRecordValue(yearData.staticValueMeta, name).map((stamp) =>
              stamp === null || stamp === undefined ? yearClock : stamp
            )
          );
        }
      }
      if (legacySchema) normalizeLegacyStaticSigns(yearData);
      continue;
    }
    if (yearData.type !== "dynamic" || !isPlainObject(yearData.months)) continue;
    for (const [month, monthData] of Object.entries(yearData.months)) {
      if (!isPlainObject(monthData)) continue;
      const monthClock = isLexicallyValidBudgetTimestamp(yearMeta?.months?.[month])
        ? yearMeta.months[month]
        : yearClock;
      if (legacySchema && !isPlainObject(monthData.manualEntryMeta)) monthData.manualEntryMeta = {};
      for (const name of legacySchema ? Object.keys(monthData.manualEntries || {}) : []) {
        const metadata = getRecordValue(monthData.manualEntryMeta, name);
        if (metadata === undefined) {
          setRecordValue(monthData.manualEntryMeta, name, { updatedAt: monthClock });
        } else if (
          isPlainObject(metadata) &&
          metadata.updatedAt === undefined &&
          metadata.deletedAt === undefined
        ) {
          metadata.updatedAt = monthClock;
        }
      }
      for (const [index, tx] of (monthData.transactions || []).entries()) {
        if (!isPlainObject(tx)) continue;
        if (legacySchema) {
          tx.id ||= makeLegacyBudgetId(
            "transaction",
            year,
            month,
            index,
            tx.date || "",
            tx.amount,
            tx.currency || "",
            tx.payee || "",
            tx.description || ""
          );
        }
        if (legacySchema && tx.updatedAt === undefined) {
          tx.updatedAt =
            [tx.updated_at, tx.last_modified_at, tx.created].find(
              isLexicallyValidBudgetTimestamp
            ) || monthClock;
        }
        if (legacySchema && !Object.prototype.hasOwnProperty.call(tx, "currency")) {
          tx.currency =
            typeof next.baseCurrency === "string" && /^[A-Z]{3}$/.test(next.baseCurrency)
              ? next.baseCurrency
              : "EUR";
        }
      }
      for (const [index, batch] of (monthData.imports || []).entries()) {
        if (!isPlainObject(batch)) continue;
        if (legacySchema) {
          batch.id ||= makeLegacyBudgetId(
            "import-batch",
            year,
            month,
            index,
            batch.hash || "",
            batch.importedAt || ""
          );
          if (batch.importedAt === undefined) batch.importedAt = monthClock;
        }
      }
    }
  }
  if (legacySchema) relocateLegacyTransactions(next);
  migrateBudgetStructureTagIdentities(next);
  return canonicalizeBudgetSavingsGroups(
    legacySchema ? migrateBudgetFinancialIdentity(next) : next
  );
}

function budgetItemMaps(yearData) {
  const byName = new Map();
  const byId = new Map();
  for (const group of yearData?.groups || []) {
    for (const category of group?.categories || []) {
      for (const item of category?.items || []) {
        if (!item?.id || !item?.name) continue;
        byName.set(item.name, item);
        byId.set(item.id, item);
      }
    }
  }
  return { byName, byId };
}

function identityForLabel(identityMap, label, byName) {
  if (Object.prototype.hasOwnProperty.call(identityMap || {}, label))
    return getRecordValue(identityMap, label);
  return byName.get(label)?.id || null;
}

export function migrateBudgetFinancialIdentity(value) {
  const next = value;
  for (const yearData of Object.values(next?.years || {})) {
    if (!isPlainObject(yearData)) continue;
    const { byName } = budgetItemMaps(yearData);
    if (yearData.type === "static") {
      if (!isPlainObject(yearData.valueItemIds)) yearData.valueItemIds = {};
      for (const label of Object.keys(yearData.values || {})) {
        if (!Object.prototype.hasOwnProperty.call(yearData.valueItemIds, label)) {
          setRecordValue(yearData.valueItemIds, label, byName.get(label)?.id || null);
        }
      }
      continue;
    }
    for (const monthData of Object.values(yearData.months || {})) {
      if (!isPlainObject(monthData)) continue;
      if (!isPlainObject(monthData.manualEntryItemIds)) monthData.manualEntryItemIds = {};
      for (const label of Object.keys(monthData.manualEntries || {})) {
        if (!Object.prototype.hasOwnProperty.call(monthData.manualEntryItemIds, label)) {
          setRecordValue(monthData.manualEntryItemIds, label, byName.get(label)?.id || null);
        }
      }
      for (const tx of monthData.transactions || []) {
        if (!isPlainObject(tx) || Object.prototype.hasOwnProperty.call(tx, "tagItemId")) continue;
        tx.tagItemId = typeof tx.tag === "string" ? byName.get(tx.tag)?.id || null : null;
      }
    }
  }
  return next;
}

function reconcileStaticIdentities(yearData, byId, byName) {
  const tieCandidate = (record) => [
    record.label,
    record.itemId ?? null,
    record.hasValues,
    record.values ?? null,
    record.hasStamps,
    record.stamps ?? null,
  ];
  const candidates = new Map();
  const labels = new Set([
    ...Object.keys(yearData.values || {}),
    ...Object.keys(yearData.staticValueMeta || {}),
    ...Object.keys(yearData.valueItemIds || {}),
  ]);
  for (const label of labels) {
    const hasValues = Object.prototype.hasOwnProperty.call(yearData.values || {}, label);
    const hasStamps = Object.prototype.hasOwnProperty.call(yearData.staticValueMeta || {}, label);
    const itemId = identityForLabel(yearData.valueItemIds, label, byName);
    const liveName = itemId && byId.get(itemId)?.name;
    const target = liveName || label;
    if (!candidates.has(target)) candidates.set(target, []);
    candidates.get(target).push({
      label,
      itemId,
      hasValues,
      values: getRecordValue(yearData.values, label),
      hasStamps,
      stamps: getRecordValue(yearData.staticValueMeta, label),
    });
  }
  yearData.values = {};
  yearData.staticValueMeta = {};
  yearData.valueItemIds = {};
  for (const [target, records] of candidates) {
    const invalidRecord = records.find(
      (record) =>
        record.hasValues &&
        (!Array.isArray(record.values) ||
          record.values.length !== 12 ||
          record.values.some((value) => !Number.isFinite(value)))
    );
    if (invalidRecord) {
      setRecordValue(yearData.values, target, clone(invalidRecord.values));
      if (invalidRecord.hasStamps) {
        setRecordValue(yearData.staticValueMeta, target, clone(invalidRecord.stamps));
      }
      setRecordValue(yearData.valueItemIds, target, invalidRecord.itemId);
      continue;
    }
    const valueRecords = records.filter((record) => record.hasValues);
    if (valueRecords.length === 0) {
      const chosen =
        records.find((record) => record.label === target) ||
        records.reduce((winner, record) =>
          budgetIncomingWins(tieCandidate(winner), tieCandidate(record)) ? record : winner
        );
      if (chosen.hasStamps) setRecordValue(yearData.staticValueMeta, target, clone(chosen.stamps));
      setRecordValue(yearData.valueItemIds, target, chosen.itemId);
      continue;
    }
    const liveRecord = valueRecords.find((record) => record.label === target);
    setRecordValue(yearData.values, target, new Array(12).fill(0));
    setRecordValue(yearData.staticValueMeta, target, new Array(12).fill(null));
    for (let month = 0; month < 12; month++) {
      let chosen = liveRecord || valueRecords[0];
      for (const record of valueRecords) {
        const candidateTs = timestampMs(record.stamps?.[month]);
        const chosenTs = timestampMs(chosen.stamps?.[month]);
        if (
          candidateTs > chosenTs ||
          (candidateTs === chosenTs &&
            chosen.label !== target &&
            record.label !== target &&
            budgetIncomingWins(tieCandidate(chosen), tieCandidate(record)))
        ) {
          chosen = record;
        }
      }
      getRecordValue(yearData.values, target)[month] = getRecordValue(chosen.values, month);
      getRecordValue(yearData.staticValueMeta, target)[month] = chosen.stamps?.[month] || null;
    }
    setRecordValue(
      yearData.valueItemIds,
      target,
      records.find((record) => byId.has(record.itemId))?.itemId ?? records[0].itemId
    );
  }
}

function reconcileManualIdentities(monthData, byId, byName) {
  const tieCandidate = (record) => [
    record.label,
    record.itemId ?? null,
    record.hasValue,
    record.value ?? null,
    record.meta,
  ];
  const candidates = new Map();
  const labels = new Set([
    ...Object.keys(monthData.manualEntries || {}),
    ...Object.keys(monthData.manualEntryMeta || {}),
    ...Object.keys(monthData.manualEntryItemIds || {}),
  ]);
  for (const label of labels) {
    const itemId = identityForLabel(monthData.manualEntryItemIds, label, byName);
    const target = (itemId && byId.get(itemId)?.name) || label;
    if (!candidates.has(target)) candidates.set(target, []);
    candidates.get(target).push({
      label,
      itemId,
      hasValue: Object.prototype.hasOwnProperty.call(monthData.manualEntries || {}, label),
      value: getRecordValue(monthData.manualEntries, label),
      meta: getRecordValue(monthData.manualEntryMeta, label) || {},
    });
  }
  monthData.manualEntries = {};
  monthData.manualEntryMeta = {};
  monthData.manualEntryItemIds = {};
  for (const [target, records] of candidates) {
    const lifecycleTs = (record) => {
      const hasUpdatedAt = Object.prototype.hasOwnProperty.call(record.meta || {}, "updatedAt");
      const hasDeletedAt = Object.prototype.hasOwnProperty.call(record.meta || {}, "deletedAt");
      if (record.hasValue && hasUpdatedAt && !hasDeletedAt) {
        return timestampMs(record.meta.updatedAt);
      }
      if (!record.hasValue && hasDeletedAt && !hasUpdatedAt) {
        return timestampMs(record.meta.deletedAt);
      }
      return 0n;
    };
    let chosen = records.find((record) => record.label === target) || records[0];
    for (const record of records) {
      const candidateTs = lifecycleTs(record);
      const chosenTs = lifecycleTs(chosen);
      if (
        candidateTs > chosenTs ||
        (candidateTs === chosenTs &&
          chosen.label !== target &&
          record.label !== target &&
          budgetIncomingWins(tieCandidate(chosen), tieCandidate(record)))
      ) {
        chosen = record;
      }
    }
    if (chosen.hasValue && !chosen.meta.deletedAt)
      setRecordValue(monthData.manualEntries, target, chosen.value);
    if (Object.keys(chosen.meta).length > 0)
      setRecordValue(monthData.manualEntryMeta, target, chosen.meta);
    setRecordValue(
      monthData.manualEntryItemIds,
      target,
      records.find((record) => byId.has(record.itemId))?.itemId ?? chosen.itemId
    );
  }
}

export function reconcileBudgetFinancialIdentities(value) {
  const next = clone(value);
  migrateBudgetFinancialIdentity(next);
  applyBudgetDeletionBarriers(next);
  for (const yearData of Object.values(next?.years || {})) {
    if (!isPlainObject(yearData)) continue;
    const { byName, byId } = budgetItemMaps(yearData);
    if (yearData.type === "static") {
      reconcileStaticIdentities(yearData, byId, byName);
      continue;
    }
    for (const monthData of Object.values(yearData.months || {})) {
      if (!isPlainObject(monthData)) continue;
      reconcileManualIdentities(monthData, byId, byName);
      for (const tx of monthData.transactions || []) {
        if (!isPlainObject(tx)) continue;
        const item = tx.tagItemId && byId.get(tx.tagItemId);
        if (item) tx.tag = item.name;
      }
    }
  }
  return next;
}

export function isBudgetItemNameReserved(yearData, name, exceptId = null) {
  const label = String(name || "").trim();
  if (!label) return false;
  if (
    Object.prototype.hasOwnProperty.call(yearData?.valueItemIds || {}, label) &&
    getRecordValue(yearData.valueItemIds, label) !== exceptId &&
    !isCausallyClearedStaticReference(yearData, label)
  ) {
    return true;
  }
  for (const monthData of Object.values(yearData?.months || {})) {
    if (
      Object.prototype.hasOwnProperty.call(monthData?.manualEntryItemIds || {}, label) &&
      getRecordValue(monthData.manualEntryItemIds, label) !== exceptId &&
      !isCausallyClearedManualReference(monthData, label)
    ) {
      return true;
    }
    if (
      (monthData?.transactions || []).some(
        (tx) => tx?.tag === label && tx.tagItemId !== undefined && tx.tagItemId !== exceptId
      )
    ) {
      return true;
    }
  }
  return false;
}

function isCausallyClearedStaticReference(yearData, label) {
  const values = getRecordValue(yearData?.values, label);
  const stamps = getRecordValue(yearData?.staticValueMeta, label);
  return (
    Array.isArray(values) &&
    values.length === 12 &&
    values.every((value) => value === 0) &&
    Array.isArray(stamps) &&
    stamps.length === 12 &&
    stamps.every(isLexicallyValidBudgetTimestamp)
  );
}

function isCausallyClearedManualReference(monthData, label) {
  return (
    !Object.prototype.hasOwnProperty.call(monthData?.manualEntries || {}, label) &&
    isLexicallyValidBudgetTimestamp(getRecordValue(monthData?.manualEntryMeta, label)?.deletedAt)
  );
}

export function rebindClearedBudgetFinancialReferences(yearData, label, itemId) {
  if (yearData?.type === "static") {
    if (isCausallyClearedStaticReference(yearData, label)) {
      setRecordValue(yearData.valueItemIds, label, itemId);
    }
    return;
  }
  for (const monthData of Object.values(yearData?.months || {})) {
    if (
      Object.prototype.hasOwnProperty.call(monthData?.manualEntryItemIds || {}, label) &&
      isCausallyClearedManualReference(monthData, label)
    ) {
      setRecordValue(monthData.manualEntryItemIds, label, itemId);
    }
  }
}

function transactionTimestamp(tx) {
  return timestampMs(tx?.updatedAt || tx?.updated_at || tx?.last_modified_at || tx?.created);
}

function periodKey(year, month) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function movedTransactionTombstone(config, tx) {
  const [year, month] = tx.movedFromPeriod.split("-");
  return getRecordValue(
    config.years?.[year]?.months?.[Number(month)]?.transactionTombstones,
    tx.id
  );
}

function latestMoveTimestamp(tx, sources) {
  return sources.reduce((latest, { config }) => {
    const move = timestampMs(movedTransactionTombstone(config, tx));
    return move > latest ? move : latest;
  }, 0n);
}

function withLatestMove(tx, year, month, sources) {
  const { movedFromPeriod } = sources
    .filter(({ sharesYear }) => sharesYear(year))
    .flatMap(({ config }) => config.years[year].months?.[month]?.transactions || [])
    .filter((other) => other?.id === tx.id && other.movedFromPeriod)
    .reduce(
      (latest, other) =>
        latestMoveTimestamp(other, sources) > latestMoveTimestamp(latest, sources) ? other : latest,
      tx
    );
  return { ...tx, movedFromPeriod };
}

function informedMonthClearDeletes(tx, year, month, sources) {
  const latestMove = latestMoveTimestamp(tx, sources);
  return sources.some(({ config, transactionIds, sharesYear }) => {
    const clearedAt = timestampMs(config.years?.[year]?.months?.[month]?.clearedAt);
    return (
      clearedAt > 0n &&
      sharesYear(year) &&
      timestampMs(tx.created) <= clearedAt &&
      !transactionIds.has(tx.id) &&
      timestampMs(movedTransactionTombstone(config, tx)) >= latestMove
    );
  });
}

export function reconcileBudgetTransactionLocations(value, ...reviewSources) {
  const next = clone(value);
  const sources = reviewSources
    .filter((source) => compareBudgetConfigReplacements(next, source) === 0)
    .map((config) => ({
      config,
      transactionIds: new Set(
        Object.values(config?.years || {}).flatMap((data) =>
          Object.values(data?.months || {}).flatMap((month) =>
            (month?.transactions || []).map((tx) => tx?.id)
          )
        )
      ),
      sharesYear: (year) =>
        config?.years?.[year]?.type === "dynamic" &&
        Boolean(next.years?.[year]) &&
        compareBudgetYearIncarnations(config.years[year], next.years[year]) === 0,
    }));
  const candidates = new Map();
  const tombstones = new Map();
  const evidence = new Map();
  for (const { config, sharesYear } of sources) {
    for (const [year, data] of Object.entries(config?.years || {})) {
      if (!sharesYear(year)) continue;
      for (const month of Object.values(data.months || {})) {
        for (const tx of month?.transactions || []) {
          if (!tx?.id) continue;
          const prior = evidence.get(tx.id);
          const incomingWins =
            !prior ||
            budgetIncomingWins(prior, tx, transactionTimestamp(prior), transactionTimestamp(tx));
          evidence.set(
            tx.id,
            incomingWins ? retainBudgetImportSource(tx, prior) : retainBudgetImportSource(prior, tx)
          );
        }
      }
    }
  }

  for (const [year, yearData] of Object.entries(next.years || {})) {
    if (yearData?.type !== "dynamic") continue;
    for (const [month, monthData] of Object.entries(yearData.months || {})) {
      const period = periodKey(year, month);
      for (const [id, deletedAt] of Object.entries(monthData?.transactionTombstones || {})) {
        const ts = timestampMs(deletedAt);
        const existing = tombstones.get(id);
        if (!existing || ts > existing.ts || (ts === existing.ts && period > existing.period)) {
          tombstones.set(id, { ts, period });
        }
      }
      for (const item of monthData?.transactions || []) {
        if (typeof item?.id !== "string" || !item.id.trim()) continue;
        const tx = item.movedFromPeriod ? withLatestMove(item, year, month, sources) : item;
        if (tx.movedFromPeriod && informedMonthClearDeletes(tx, year, month, sources)) continue;
        const record = {
          tx: retainBudgetImportSource(tx, evidence.get(tx.id)),
          ts: transactionTimestamp(tx),
          period,
        };
        const existing = candidates.get(tx.id);
        if (
          !existing ||
          record.ts > existing.ts ||
          (record.ts === existing.ts && record.period > existing.period)
        ) {
          record.tx = retainBudgetImportSource(record.tx, existing?.tx);
          candidates.set(tx.id, record);
        } else {
          existing.tx = retainBudgetImportSource(existing.tx, record.tx);
        }
      }
    }
  }

  const survivingPeriods = new Map();
  for (const [id, candidate] of candidates) {
    const tombstone = tombstones.get(id);
    const isMoveSource =
      tombstone &&
      tombstone.ts === candidate.ts &&
      candidate.tx.movedFromPeriod === tombstone.period;
    if (!tombstone || tombstone.ts < candidate.ts || isMoveSource) {
      survivingPeriods.set(id, candidate.period);
    }
  }

  for (const [year, yearData] of Object.entries(next.years || {})) {
    if (yearData?.type !== "dynamic") continue;
    for (const [month, monthData] of Object.entries(yearData.months || {})) {
      const period = periodKey(year, month);
      monthData.transactions = (monthData.transactions || [])
        .filter((tx) => !tx?.id || survivingPeriods.get(tx.id) === period)
        .map((tx) => candidates.get(tx?.id)?.tx || tx);
    }
  }

  for (const id of survivingPeriods.keys()) {
    const { tx } = candidates.get(id);
    if (!tx.movedFromPeriod) continue;
    const [year, month] = tx.movedFromPeriod.split("-");
    const sourceMonth = next.years?.[year]?.months?.[Number(month)];
    if (!sourceMonth) continue;
    for (const { config, sharesYear } of sources) {
      if (!sharesYear(year)) continue;
      const deletedAt = movedTransactionTombstone(config, tx);
      const kept = getRecordValue(sourceMonth.transactionTombstones, id);
      if (timestampMs(deletedAt) <= timestampMs(kept)) continue;
      if (!sourceMonth.transactionTombstones) sourceMonth.transactionTombstones = {};
      setRecordValue(sourceMonth.transactionTombstones, id, deletedAt);
    }
  }
  return next;
}

function timestampMs(value) {
  return isLexicallyValidBudgetTimestamp(value) ? isoTimestampMicroseconds(value) : 0n;
}

function budgetYearIncarnation(yearData) {
  const id = typeof yearData?.incarnationId === "string" ? yearData.incarnationId.trim() : "";
  const createdAt = yearData?.incarnationCreatedAt;
  if (id && isLexicallyValidBudgetTimestamp(createdAt)) {
    return { id, createdAt, explicit: true };
  }
  return { id: "legacy", createdAt: null, explicit: false };
}

export function budgetYearIncarnationIdentity(yearData) {
  const incarnation = budgetYearIncarnation(yearData);
  return incarnation.explicit ? `v2:${incarnation.id}:${incarnation.createdAt}` : "legacy";
}

export function compareBudgetYearIncarnations(currentYear, incomingYear) {
  const current = budgetYearIncarnation(currentYear);
  const incoming = budgetYearIncarnation(incomingYear);
  if (current.id === incoming.id && current.explicit === incoming.explicit) return 0;
  if (current.explicit !== incoming.explicit) return current.explicit ? 1 : -1;
  const currentKey = [timestampMs(current.createdAt), budgetMergeTieKey(current.id)];
  const incomingKey = [timestampMs(incoming.createdAt), budgetMergeTieKey(incoming.id)];
  if (currentKey[0] !== incomingKey[0]) return currentKey[0] > incomingKey[0] ? 1 : -1;
  return currentKey[1] > incomingKey[1] ? 1 : -1;
}

export function compareBudgetConfigReplacements(current, incoming) {
  const identity = (value) => ({
    incarnationId: value?.replacementId,
    incarnationCreatedAt: value?.replacementCreatedAt,
  });
  return compareBudgetYearIncarnations(identity(current), identity(incoming));
}

export function budgetYearSemanticLatestTs(config, year) {
  let latest = 0n;
  const include = (timestamp) => {
    const candidate = timestampMs(timestamp);
    if (candidate > latest) latest = candidate;
  };
  const entry = config?._mergeMeta?.years?.[year];
  if (!entry || typeof entry !== "object") include(entry);
  else {
    include(entry.__year);
    for (const timestamp of Object.values(entry.months || {})) include(timestamp);
  }

  const yearData = config?.years?.[year];
  if (!yearData || typeof yearData !== "object") return latest;
  include(yearData.incarnationCreatedAt);
  for (const timestamp of Object.values(yearData.schemaTombstones || {})) include(timestamp);
  for (const record of Object.values(yearData.rowDeletionTombstones || {}))
    include(record.deletedAt);
  for (const record of [
    ...(yearData.deletionRelations?.rows || []),
    ...(yearData.deletionRelations?.transactions || []),
  ])
    include(record.updatedAt);
  for (const group of yearData.groups || []) {
    include(group?.updatedAt);
    for (const category of group?.categories || []) {
      include(category?.updatedAt);
      for (const item of category?.items || []) include(item?.updatedAt);
    }
  }
  for (const stamps of Object.values(yearData.staticValueMeta || {})) {
    for (const timestamp of stamps || []) include(timestamp);
  }
  for (const monthData of Object.values(yearData.months || {})) {
    include(monthData?.clearedAt);
    for (const tx of monthData?.transactions || []) {
      include(tx?.householdShareIntent?.updatedAt);
      for (const field of ["updatedAt", "updated_at", "last_modified_at", "created"]) {
        include(tx?.[field]);
      }
    }
    for (const metadata of Object.values(monthData?.manualEntryMeta || {})) {
      include(metadata?.updatedAt);
      include(metadata?.deletedAt);
    }
    for (const batch of monthData?.imports || []) {
      include(batch?.importedAt);
      include(batch?.lastReviewedAt);
    }
    for (const field of ["importBatchTombstones", "transactionTombstones"]) {
      for (const timestamp of Object.values(monthData?.[field] || {})) include(timestamp);
    }
  }
  return latest;
}

export function budgetConfigSemanticLatestTs(config) {
  if (!isPlainObject(config)) return 0n;
  let latest = 0n;
  const include = (timestamp) => {
    const candidate = timestampMs(timestamp);
    if (candidate > latest) latest = candidate;
  };
  include(config.replacementCreatedAt);
  for (const definition of config.catalogLibrary?.definitions || []) {
    include(definition?.updatedAt);
    include(definition?.deletedAt);
  }
  for (const timestamp of Object.values(config._mergeMeta?.topLevel || {})) include(timestamp);
  for (const timestamp of Object.values(config.yearTombstones || {})) include(timestamp);
  for (const year of Object.keys(config.years || {})) {
    const candidate = budgetYearSemanticLatestTs(config, year);
    if (candidate > latest) latest = candidate;
  }
  for (const entry of Object.values(config.fxRates || {})) {
    if (!isPlainObject(entry)) continue;
    include(entry.fetchedAt);
    include(entry.updatedAt);
  }
  for (const entries of Object.values(config.fxRatesByDate || {})) {
    for (const entry of Object.values(entries || {})) {
      if (!isPlainObject(entry)) continue;
      include(entry.fetchedAt);
      include(entry.updatedAt);
    }
  }
  for (const rule of config.importRules || []) {
    include(rule?.createdAt);
    include(rule?.updatedAt);
  }
  return latest;
}

export function budgetCausalTimestamp(observed, nowMs = Date.now()) {
  const configs = Array.isArray(observed) ? observed : [observed];
  const latest = configs.reduce((maximum, config) => {
    const candidate = budgetConfigSemanticLatestTs(config);
    return candidate > maximum ? candidate : maximum;
  }, 0n);
  const trustedNowMs = Number.isFinite(nowMs) ? Math.trunc(nowMs) : Date.now();
  const nextObservedMs = latest / 1000n + 1n;
  const authoredMs = nextObservedMs > BigInt(trustedNowMs) ? nextObservedMs : BigInt(trustedNowMs);
  return new Date(Number(authoredMs)).toISOString();
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function latestTimestamp(a, b) {
  return timestampMs(a) >= timestampMs(b) ? a : b;
}

function flattenSchema(groups = []) {
  const records = [];
  for (const group of groups) {
    const { categories = [], ...groupFields } = group;
    records.push({ ...groupFields, kind: "group", parentId: null });
    for (const category of categories) {
      const { items = [], ...categoryFields } = category;
      records.push({ ...categoryFields, kind: "category", parentId: group.id });
      for (const item of items) {
        records.push({ ...item, kind: "item", parentId: category.id });
      }
    }
  }
  return records;
}

function recordTimestamp(record) {
  return timestampMs(record?.updatedAt);
}

export function mergeBudgetSchemaTrees(currentYear, incomingYear, year) {
  const normalizedCurrent = migrateBudgetSchema({ years: { [year]: clone(currentYear) } }).years[
    year
  ];
  const normalizedIncoming = migrateBudgetSchema({ years: { [year]: clone(incomingYear) } }).years[
    year
  ];
  const currentRecords = new Map(
    flattenSchema(normalizedCurrent.groups).map((node) => [node.id, node])
  );
  const incomingRecords = new Map(
    flattenSchema(normalizedIncoming.groups).map((node) => [node.id, node])
  );
  const tombstones = {};
  let rowDeletions = mergeBudgetRowDeletions(
    normalizedCurrent.rowDeletionTombstones,
    normalizedIncoming.rowDeletionTombstones
  );
  rowDeletions = expandBudgetRowDeletions(normalizedCurrent, rowDeletions);
  rowDeletions = expandBudgetRowDeletions(normalizedIncoming, rowDeletions);
  for (const source of [normalizedCurrent.schemaTombstones, normalizedIncoming.schemaTombstones]) {
    for (const [id, ts] of Object.entries(source || {})) {
      setRecordValue(tombstones, id, latestTimestamp(getRecordValue(tombstones, id), ts));
    }
  }

  const chosen = new Map();
  for (const id of new Set([...currentRecords.keys(), ...incomingRecords.keys()])) {
    if (getRecordValue(rowDeletions, id)) continue;
    const current = currentRecords.get(id);
    const incoming = incomingRecords.get(id);
    let record;
    let writeTs;
    if (!current) {
      record = incoming;
      writeTs = recordTimestamp(incoming);
    } else if (!incoming) {
      record = current;
      writeTs = recordTimestamp(current);
    } else {
      const currentTs = recordTimestamp(current);
      const incomingTs = recordTimestamp(incoming);
      record = budgetIncomingWins(current, incoming, currentTs, incomingTs) ? incoming : current;
      writeTs = currentTs > incomingTs ? currentTs : incomingTs;
    }
    if (getRecordValue(tombstones, id) && timestampMs(getRecordValue(tombstones, id)) >= writeTs)
      continue;
    chosen.set(id, clone(record));
  }

  const compareStableIds = (left, right) => {
    const leftKey = budgetMergeTieKey(String(left ?? ""));
    const rightKey = budgetMergeTieKey(String(right ?? ""));
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  };
  const sortNodes = (nodes) =>
    nodes.sort(
      (a, b) => Number(a.order || 0) - Number(b.order || 0) || compareStableIds(a.id, b.id)
    );
  const groups = sortNodes(
    [...chosen.values()].filter((node) => node.kind === "group" && node.parentId == null)
  ).map(({ kind: _kind, parentId: _parentId, ...node }) => ({ ...node, categories: [] }));
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  for (const record of sortNodes([...chosen.values()].filter((node) => node.kind === "category"))) {
    const parent = groupsById.get(record.parentId);
    if (!parent) continue;
    const node = { ...record };
    delete node.kind;
    delete node.parentId;
    parent.categories.push({ ...node, items: [] });
  }
  const categoriesById = new Map(
    groups.flatMap((group) => group.categories.map((category) => [category.id, category]))
  );
  for (const record of sortNodes([...chosen.values()].filter((node) => node.kind === "item"))) {
    const parent = categoriesById.get(record.parentId);
    if (!parent) continue;
    const node = { ...record };
    delete node.kind;
    delete node.parentId;
    parent.items.push(node);
  }
  return {
    groups,
    schemaTombstones: tombstones,
    ...(Object.keys(rowDeletions).length ? { rowDeletionTombstones: rowDeletions } : {}),
  };
}

export function mergeBudgetStaticValues(currentYear, incomingYear, mergedGroups = []) {
  const values = {};
  const meta = {};
  const valueItemIds = {};
  const liveItemIdsByName = new Map();
  const mergedItemTypesById = new Map();
  for (const group of mergedGroups || []) {
    for (const category of group.categories || []) {
      for (const item of category.items || []) {
        liveItemIdsByName.set(item.name, item.id);
        mergedItemTypesById.set(item.id, group.type);
      }
    }
  }
  const itemTypesById = (yearData) => {
    const result = new Map();
    for (const group of yearData?.groups || []) {
      for (const category of group.categories || []) {
        for (const item of category.items || []) result.set(item.id, group.type);
      }
    }
    return result;
  };
  const currentItemTypesById = itemTypesById(currentYear);
  const incomingItemTypesById = itemTypesById(incomingYear);
  const names = new Set([
    ...Object.keys(currentYear.values || {}),
    ...Object.keys(incomingYear.values || {}),
    ...Object.keys(currentYear.staticValueMeta || {}),
    ...Object.keys(incomingYear.staticValueMeta || {}),
  ]);
  for (const name of names) {
    const currentHasIdentity = Object.prototype.hasOwnProperty.call(
      currentYear.valueItemIds || {},
      name
    );
    const incomingHasIdentity = Object.prototype.hasOwnProperty.call(
      incomingYear.valueItemIds || {},
      name
    );
    const currentIdentity = getRecordValue(currentYear.valueItemIds, name);
    const incomingIdentity = getRecordValue(incomingYear.valueItemIds, name);
    let allowCurrent = true;
    let allowIncoming = true;
    let chosenIdentity;
    if (currentHasIdentity && incomingHasIdentity && currentIdentity !== incomingIdentity) {
      const liveIdentity = liveItemIdsByName.get(name);
      if (liveIdentity === currentIdentity && liveIdentity !== incomingIdentity) {
        allowIncoming = false;
        chosenIdentity = currentIdentity;
      } else if (liveIdentity === incomingIdentity && liveIdentity !== currentIdentity) {
        allowCurrent = false;
        chosenIdentity = incomingIdentity;
      } else {
        const currentLatest = (getRecordValue(currentYear.staticValueMeta, name) || []).reduce(
          (latest, stamp) => {
            const candidate = timestampMs(stamp);
            return candidate > latest ? candidate : latest;
          },
          0n
        );
        const incomingLatest = (getRecordValue(incomingYear.staticValueMeta, name) || []).reduce(
          (latest, stamp) => {
            const candidate = timestampMs(stamp);
            return candidate > latest ? candidate : latest;
          },
          0n
        );
        const chooseIncoming =
          incomingLatest > currentLatest ||
          (incomingLatest === currentLatest &&
            budgetMergeTieKey(String(incomingIdentity ?? "")) >
              budgetMergeTieKey(String(currentIdentity ?? "")));
        allowCurrent = !chooseIncoming;
        allowIncoming = chooseIncoming;
        chosenIdentity = chooseIncoming ? incomingIdentity : currentIdentity;
      }
    }
    setRecordValue(values, name, new Array(12).fill(0));
    setRecordValue(meta, name, new Array(12).fill(null));
    for (let month = 0; month < 12; month++) {
      const currentStamp = getRecordValue(currentYear.staticValueMeta, name)?.[month] || null;
      const incomingStamp = getRecordValue(incomingYear.staticValueMeta, name)?.[month] || null;
      const currentTs = timestampMs(currentStamp);
      const incomingTs = timestampMs(incomingStamp);
      const currentCandidate = {
        hasValue: Array.isArray(getRecordValue(currentYear.values, name)),
        value: getRecordValue(currentYear.values, name)?.[month] ?? 0,
        itemId: currentIdentity ?? null,
      };
      const incomingCandidate = {
        hasValue: Array.isArray(getRecordValue(incomingYear.values, name)),
        value: getRecordValue(incomingYear.values, name)?.[month] ?? 0,
        itemId: incomingIdentity ?? null,
      };
      const useIncoming =
        allowIncoming &&
        (!allowCurrent ||
          budgetIncomingWins(currentCandidate, incomingCandidate, currentTs, incomingTs));
      const selectedValue = Number(
        useIncoming
          ? getRecordValue(incomingYear.values, name)?.[month] || 0
          : getRecordValue(currentYear.values, name)?.[month] || 0
      );
      const selectedIdentity = useIncoming ? incomingIdentity : currentIdentity;
      const selectedType = (useIncoming ? incomingItemTypesById : currentItemTypesById).get(
        selectedIdentity
      );
      const liveType = mergedItemTypesById.get(selectedIdentity);
      getRecordValue(values, name)[month] =
        Number.isFinite(selectedValue) &&
        selectedValue !== 0 &&
        selectedType &&
        liveType &&
        selectedType !== liveType &&
        !(selectedType === "savings" && liveType === "expense")
          ? Math.abs(selectedValue) * (liveType === "income" ? 1 : -1)
          : selectedValue;
      getRecordValue(meta, name)[month] = useIncoming ? incomingStamp : currentStamp;
    }
    if (currentHasIdentity || incomingHasIdentity) {
      setRecordValue(
        valueItemIds,
        name,
        chosenIdentity !== undefined
          ? chosenIdentity
          : incomingHasIdentity
            ? incomingIdentity
            : currentIdentity
      );
    }
  }
  return { values, staticValueMeta: meta, valueItemIds };
}
