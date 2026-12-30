import {
  CATALOG_CANONICAL_IDS,
  CATALOG_ENTRY_DEFINITIONS,
  LEGACY_CATALOG_ENTRY_DEFINITIONS,
  INTERMEDIATE_CATALOG_ENTRY_DEFINITIONS,
  en,
  ptBR,
} from "./catalogMessages";
import { budgetMergeTieKey } from "./mergeOrder";

export const BUDGET_CATALOG_VERSION = 1;
export const BUDGET_CATALOG = CATALOG_ENTRY_DEFINITIONS;
export const BUDGET_LEGACY_CATALOG = LEGACY_CATALOG_ENTRY_DEFINITIONS;
export const BUDGET_COMPATIBLE_CATALOG = [
  ...new Map(
    [...BUDGET_LEGACY_CATALOG, ...INTERMEDIATE_CATALOG_ENTRY_DEFINITIONS, ...BUDGET_CATALOG].map(
      (entry) => [entry.id, entry]
    )
  ).values(),
];
export const BUDGET_PLANNING_GROUPS = [
  { id: "fixed_essentials", type: "expense" },
  { id: "variable_essentials", type: "expense" },
  { id: "non_monthly_essentials", type: "expense" },
  { id: "discretionary", type: "discretionary" },
  { id: "income", type: "income" },
];

const entries = new Map(BUDGET_COMPATIBLE_CATALOG.map((entry) => [entry.id, entry]));
const purposeSections = new Set(BUDGET_COMPATIBLE_CATALOG.map((entry) => entry.id.split(".")[0]));
const planning = new Map(BUDGET_PLANNING_GROUPS.map((entry) => [entry.id, entry]));
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const stableId = (value) => typeof value === "string" && value.length > 0 && value === value.trim();
const conceptId = (value) =>
  typeof value === "string" && /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(value);
const clone = (value) => JSON.parse(JSON.stringify(value));
const text = (lang) => (lang === "pt-BR" ? ptBR : en);
const normalizeSearch = (value) =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function getCanonicalBudgetCatalogId(id) {
  return typeof id === "string" && own(CATALOG_CANONICAL_IDS, id)
    ? CATALOG_CANONICAL_IDS[id]
    : null;
}

export function getBudgetCatalogLabel(node, lang = "en") {
  const localized = node?.localizedNames?.[lang === "pt-BR" ? "pt-BR" : "en"];
  if (localized !== undefined) return localized;
  if (node?.catalogLabelMode !== "default") return node?.name ?? "";
  const messages = text(lang);
  return (
    messages.entries[node.catalogId]?.label ??
    messages.planning[`planning.${node.planningGroup}`]?.label ??
    node.name ??
    ""
  );
}

export function getBudgetItemLabel(category, item, lang = "en") {
  if (
    category?.items?.length === 1 &&
    category.catalogLabelMode === "default" &&
    item?.catalogLabelMode === "default" &&
    category.catalogId === item.catalogId &&
    category.catalogId &&
    !category.catalogId.startsWith("income.")
  )
    return getBudgetCatalogLabel(category, lang);
  const label = getBudgetCatalogLabel(item, lang);
  if (!item?.localizedNames || item.localizedNames.en === item.localizedNames["pt-BR"])
    return label;
  const parent = getBudgetCatalogLabel(category, lang);
  const prefixes = [parent];
  if (lang === "pt-BR" && category?.catalogId === "income.salary" && item?.localizedNames)
    prefixes.push("Salário");
  for (const prefix of prefixes)
    for (const separator of [" — ", " – ", " - ", ": "])
      if (prefix && label.startsWith(prefix + separator))
        return label.slice(prefix.length + separator.length);
  return label;
}

export function getBudgetCatalogChoices(lang = "en", { type, query = "" } = {}) {
  if (type && !["income", "expense", "discretionary"].includes(type)) return [];
  const messages = text(lang);
  const needle = normalizeSearch(query.trim());
  return BUDGET_CATALOG.filter(
    (entry) => !type || entry.type === (type === "income" ? "income" : "expense")
  )
    .map((entry) => ({
      ...entry,
      ...messages.entries[entry.id],
      sectionLabel: messages.sections[entry.section],
    }))
    .filter(
      (entry) =>
        !needle ||
        normalizeSearch(
          [
            entry.label,
            entry.description,
            entry.sectionLabel,
            ...en.entries[entry.id].aliases,
            ...ptBR.entries[entry.id].aliases,
            en.entries[entry.id].label,
            ptBR.entries[entry.id].label,
            ...BUDGET_LEGACY_CATALOG.filter(
              (legacy) => getCanonicalBudgetCatalogId(legacy.id) === entry.id
            ).flatMap(({ id }) => [
              en.entries[id].label,
              ptBR.entries[id].label,
              ...en.entries[id].aliases,
              ...ptBR.entries[id].aliases,
            ]),
          ].join(" ")
        ).includes(needle)
    );
}

function requireCreation(id, timestamp, name) {
  if (
    !stableId(id) ||
    typeof timestamp !== "string" ||
    !Number.isFinite(Date.parse(timestamp)) ||
    (name !== undefined && (typeof name !== "string" || !name.trim()))
  ) {
    throw new TypeError("Invalid Budget catalog creation identity");
  }
}

export function makeBudgetCatalogCategory(
  catalogId,
  { id, itemId, timestamp, name, itemName } = {}
) {
  const entry = entries.get(catalogId);
  if (!entry || !stableId(itemId) || itemId === id)
    throw new TypeError("Invalid Budget catalog category");
  requireCreation(id, timestamp, name);
  requireCreation(itemId, timestamp, itemName);
  const label = name ?? en.entries[catalogId].label;
  const fields = { catalogId, catalogLabelMode: name === undefined ? "default" : "custom" };
  return {
    id,
    name: label,
    ...fields,
    updatedAt: timestamp,
    items: [{ id: itemId, name: itemName ?? label, ...fields, order: 0, updatedAt: timestamp }],
  };
}

export function makeBudgetCatalogGroup(planningGroup, { id, timestamp, name } = {}) {
  const entry = planning.get(planningGroup);
  if (!entry) throw new TypeError("Invalid Budget planning group");
  requireCreation(id, timestamp, name);
  return {
    id,
    name: name ?? en.planning[`planning.${planningGroup}`].label,
    type: entry.type,
    planningGroup,
    catalogLabelMode: name === undefined ? "default" : "custom",
    updatedAt: timestamp,
    categories: [],
  };
}

export function setBudgetCatalogArchived(node, archived, timestamp) {
  if (typeof archived !== "boolean") throw new TypeError("Invalid Budget archive state");
  if (Boolean(node.archived) === archived) return node;
  requireCreation(node.id, timestamp);
  return { ...node, archived, updatedAt: timestamp };
}

export function reclassifyBudgetCatalogNode(node, type, timestamp) {
  const section = typeof node.catalogId === "string" ? node.catalogId.split(".")[0] : "";
  const removePurpose =
    purposeSections.has(section) && (section === "income") !== (type === "income");
  const removePlanning =
    own(node, "planningGroup") && planning.get(node.planningGroup)?.type !== type;
  if (!removePurpose && !removePlanning) return node;
  const result = { ...node, updatedAt: timestamp };
  delete result.libraryDefinitionId;
  if (removePurpose) delete result.catalogId;
  if (removePlanning) delete result.planningGroup;
  if (!own(result, "catalogId") && !own(result, "planningGroup")) delete result.catalogLabelMode;
  return result;
}

function treeItems(yearData) {
  return (yearData?.groups || []).flatMap((group) =>
    (group.categories || []).flatMap((category) =>
      (category.items || []).map((item) => ({ group, category, item }))
    )
  );
}

export function getBudgetFinancialItems(yearData) {
  const items = treeItems(yearData);
  if (!own(yearData || {}, "financialOrder")) return items;
  const ranks = new Map(yearData.financialOrder.map((id, index) => [id, index]));
  return items.sort((left, right) => {
    const a = ranks.get(left.item.id);
    const b = ranks.get(right.item.id);
    if (a !== undefined || b !== undefined) return (a ?? Infinity) - (b ?? Infinity);
    const ak = budgetMergeTieKey(left.item.id);
    const bk = budgetMergeTieKey(right.item.id);
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
}

export function getBudgetCatalogTagOptions(yearData, lang = "en", unavailableItemIds = new Set()) {
  const options = treeItems(yearData).map(({ group, category, item }) => {
    const categoryLabel = getBudgetCatalogLabel(category, lang);
    const itemLabel = getBudgetItemLabel(category, item, lang);
    return {
      value: item.name,
      itemId: item.id,
      label:
        category.catalogId && !item.localizedNames && categoryLabel !== itemLabel
          ? `${categoryLabel} / ${itemLabel}`
          : itemLabel,
      contextLabel: `${getBudgetCatalogLabel(group, lang)} / ${categoryLabel}${categoryLabel !== itemLabel ? ` / ${itemLabel}` : ""}`,
      archived: Boolean(
        group.archived || category.archived || item.archived || unavailableItemIds.has(item.id)
      ),
    };
  });
  const labelCounts = new Map();
  for (const { label } of options) labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
  const contextual = options.map(({ contextLabel, ...option }) => ({
    ...option,
    label: labelCounts.get(option.label) > 1 ? contextLabel : option.label,
  }));
  const contextualCounts = new Map();
  for (const { label } of contextual)
    contextualCounts.set(label, (contextualCounts.get(label) || 0) + 1);
  return contextual.map((option) => ({
    ...option,
    label:
      contextualCounts.get(option.label) > 1 ? `${option.label} / ${option.value}` : option.label,
  }));
}

export function mergeBudgetCatalogYearMetadata(selected, current, incoming) {
  const result = { ...selected };
  for (const key of ["financialOrder", "catalogLineage"]) {
    const left = own(current || {}, key);
    const right = own(incoming || {}, key);
    if (left && right && budgetMergeTieKey(current[key]) !== budgetMergeTieKey(incoming[key]))
      throw new TypeError("Conflicting immutable Budget catalog baseline");
    if (left || right) result[key] = clone(left ? current[key] : incoming[key]);
  }
  return result;
}

export function captureBudgetFinancialBaselines(config, { mappingId }) {
  const result = clone(config);
  for (const yearData of Object.values(result.years)) {
    if (own(yearData, "catalogLineage")) continue;
    const assignments = treeItems(yearData).map(({ group, category, item }) => ({
      itemId: item.id,
      sourceGroupId: group.id,
      sourceCategoryId: category.id,
      destinationGroupId: group.id,
      destinationCategoryId: category.id,
      catalogId: null,
    }));
    const order = assignments.map(({ itemId }) => itemId);
    if (
      own(yearData, "financialOrder") &&
      JSON.stringify(yearData.financialOrder) !== JSON.stringify(order)
    )
      throw new TypeError("Cannot infer grouping for an existing financial order");
    yearData.financialOrder = order;
    yearData.catalogLineage = {
      schemaVersion: 1,
      catalogVersion: BUDGET_CATALOG_VERSION,
      mappingId,
      sourceGroups: clone(yearData.groups),
      assignments,
    };
  }
  return result;
}

function manifestYear(value) {
  return Array.isArray(value) ? { items: value, groups: [] } : value;
}

function readMappings(yearData, value) {
  const year = manifestYear(value);
  if (
    !object(year) ||
    !Array.isArray(year.items) ||
    (year.groups !== undefined && !Array.isArray(year.groups))
  )
    throw new TypeError("Every Budget year requires an explicit item mapping");
  const live = treeItems(yearData);
  const liveIds = new Set(live.map(({ item }) => item.id));
  const mappings = new Map();
  for (const row of year.items) {
    if (
      !object(row) ||
      !liveIds.has(row.itemId) ||
      mappings.has(row.itemId) ||
      (row.preserve === true ? own(row, "catalogId") : !entries.has(row.catalogId))
    )
      throw new TypeError("Unknown, duplicate or ambiguous Budget source mapping");
    mappings.set(row.itemId, row.preserve === true ? null : row.catalogId);
  }
  if (mappings.size !== liveIds.size || liveIds.size !== live.length)
    throw new TypeError("Every Budget source item must be mapped exactly once");
  const groupMappings = new Map();
  for (const row of year.groups || []) {
    const group = yearData.groups.find((candidate) => candidate.id === row?.groupId);
    if (
      !object(row) ||
      !group ||
      groupMappings.has(row.groupId) ||
      planning.get(row.planningGroup)?.type !== group.type
    )
      throw new TypeError("Budget planning mapping cannot change financial classification");
    groupMappings.set(row.groupId, row.planningGroup);
  }
  return { mappings, groupMappings };
}

export function applyBudgetCatalogMapping(config, manifest, { timestamp } = {}) {
  if (
    !object(config?.years) ||
    !object(manifest) ||
    manifest.schemaVersion !== 1 ||
    !stableId(manifest.id) ||
    !object(manifest.years) ||
    Object.keys(config.years).length !== Object.keys(manifest.years).length ||
    Object.keys(config.years).some((year) => !own(manifest.years, year))
  )
    throw new TypeError("Budget mapping must explicitly cover every saved year");
  requireCreation(manifest.id, timestamp);
  const result = clone(config);
  for (const [year, yearData] of Object.entries(result.years)) {
    const { mappings, groupMappings } = readMappings(yearData, manifest.years[year]);
    if (yearData.catalogLineage) {
      const lineage = yearData.catalogLineage;
      if (
        lineage.mappingId !== manifest.id ||
        lineage.assignments.length !== mappings.size ||
        lineage.assignments.some(
          (row) => !mappings.has(row.itemId) || mappings.get(row.itemId) !== row.catalogId
        ) ||
        [...groupMappings].some(
          ([id, choice]) =>
            yearData.groups.find((group) => group.id === id)?.planningGroup !== choice
        )
      )
        throw new TypeError("Budget preview already has a different mapping");
      continue;
    }
    const sourceGroups = clone(yearData.groups);
    const financialOrder = treeItems(yearData).map(({ item }) => item.id);
    const assignments = [];
    const originalCategoryIds = new Set(
      sourceGroups.flatMap((group) => group.categories.map((category) => category.id))
    );
    const liveCategoryIds = new Set();
    const allNodeIds = new Set(
      sourceGroups.flatMap((group) => [
        group.id,
        ...group.categories.flatMap((category) => [
          category.id,
          ...category.items.map((item) => item.id),
        ]),
      ])
    );
    for (const group of yearData.groups) {
      if (groupMappings.has(group.id)) {
        group.planningGroup = groupMappings.get(group.id);
        group.catalogLabelMode = "default";
        delete group.localizedNames;
        group.updatedAt = timestamp;
      }
      const buckets = new Map();
      for (const category of group.categories) {
        if (category.items.length === 0)
          buckets.set(JSON.stringify(["preserve", category.id]), {
            category,
            catalogId: null,
            sources: [],
          });
        for (const item of category.items) {
          const catalogId = mappings.get(item.id);
          const entry = entries.get(catalogId);
          if (
            entry &&
            (group.type === "savings" || (entry.type === "income") !== (group.type === "income"))
          )
            throw new TypeError("Catalog purpose cannot change income/spending accounting");
          const key = JSON.stringify(
            catalogId ? ["catalog", catalogId] : ["preserve", category.id]
          );
          if (!buckets.has(key)) buckets.set(key, { category, catalogId, sources: [] });
          buckets.get(key).sources.push({ category, item });
        }
      }
      const nextCategories = [];
      for (const bucket of buckets.values()) {
        const { catalogId, sources } = bucket;
        const original = bucket.category;
        const sameWholeCategory =
          sources.length === original.items.length &&
          sources.every((row) => row.category.id === original.id);
        if (sources.some(({ category }) => (category.tags || []).length > 0) && !sameWholeCategory)
          throw new TypeError("Tagged Budget category scope requires a separate reviewed mapping");
        const keepIdentity = !catalogId || sameWholeCategory;
        const id = keepIdentity
          ? original.id
          : `catalog:${JSON.stringify([manifest.id, year, group.id, catalogId])}`;
        if (!keepIdentity && allNodeIds.has(id))
          throw new TypeError("Budget destination identity collision");
        allNodeIds.add(id);
        liveCategoryIds.add(id);
        const category = keepIdentity
          ? { ...original }
          : { id, name: en.entries[catalogId].label, updatedAt: timestamp };
        if (catalogId) {
          category.catalogId = catalogId;
          category.catalogLabelMode = "default";
          delete category.localizedNames;
          category.updatedAt = timestamp;
        }
        category.items = sources.map(({ category: sourceCategory, item }, order) => {
          assignments.push({
            itemId: item.id,
            sourceGroupId: group.id,
            sourceCategoryId: sourceCategory.id,
            destinationGroupId: group.id,
            destinationCategoryId: id,
            catalogId,
          });
          if (catalogId && sources.length === 1) {
            const translated = {
              ...item,
              catalogId,
              catalogLabelMode: "default",
              order,
              updatedAt: timestamp,
            };
            delete translated.localizedNames;
            return translated;
          }
          return sourceCategory.id === id && item.order === order
            ? item
            : { ...item, order, updatedAt: timestamp };
        });
        if (category.order !== nextCategories.length) category.updatedAt = timestamp;
        category.order = nextCategories.length;
        nextCategories.push(category);
      }
      const names = new Map();
      for (const category of nextCategories) {
        for (const lang of ["en", "pt-BR"]) {
          const labelKey = JSON.stringify([lang, getBudgetCatalogLabel(category, lang)]);
          if (
            names.has(labelKey) &&
            (category.catalogLabelMode === "default" ||
              names.get(labelKey).catalogLabelMode === "default")
          )
            throw new TypeError("Budget destination name collision");
          names.set(labelKey, category);
        }
      }
      group.categories = nextCategories;
    }
    const tombstones = { ...(yearData.schemaTombstones || {}) };
    for (const id of originalCategoryIds)
      if (!liveCategoryIds.has(id))
        Object.defineProperty(tombstones, id, {
          value: timestamp,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    yearData.schemaTombstones = tombstones;
    yearData.financialOrder = financialOrder;
    yearData.catalogLineage = {
      schemaVersion: 1,
      catalogVersion: BUDGET_CATALOG_VERSION,
      mappingId: manifest.id,
      sourceGroups,
      assignments,
    };
    result._mergeMeta ??= {};
    result._mergeMeta.years ??= {};
    result._mergeMeta.years[year] = { ...result._mergeMeta.years[year], __year: timestamp };
  }
  const issues = budgetCatalogMetadataIssues(result);
  if (issues.length) throw new TypeError(issues[0].message);
  return result;
}

export function budgetCatalogMetadataIssues(config) {
  const issues = [];
  const libraryDefinitions = new Map(
    (Array.isArray(config?.catalogLibrary?.definitions) ? config.catalogLibrary.definitions : [])
      .filter(object)
      .map((entry) => [entry.id, entry])
  );
  const add = (path, message) =>
    issues.push({ code: "catalog_metadata", path, message, repairable: false });
  const nodeMetadata = (node, path, kind, type) => {
    if (!object(node)) return;
    if (own(node, "archived") && typeof node.archived !== "boolean")
      add(`${path}.archived`, "Budget archive state must be boolean");
    if (own(node, "localizedNames")) {
      const labels = node.localizedNames;
      const definition = libraryDefinitions.get(node.libraryDefinitionId);
      const legacyDisplay =
        typeof definition?.id === "string" &&
        definition.id.startsWith("custom:") &&
        typeof definition.originKey === "string" &&
        definition.originKey.trim() &&
        labels?.en === definition.name &&
        labels?.["pt-BR"] === definition.name;
      if (
        !object(labels) ||
        Object.keys(labels).length !== 2 ||
        !["en", "pt-BR"].every(
          (locale) =>
            own(labels, locale) &&
            typeof labels[locale] === "string" &&
            labels[locale].trim().length > 0 &&
            ([...labels[locale]].length <= 200 || legacyDisplay)
        )
      )
        add(
          `${path}.localizedNames`,
          "Budget display names require English and Portuguese labels of 1–200 characters"
        );
    }
    const hasCatalog = own(node, "catalogId");
    const hasPlanning = own(node, "planningGroup");
    if (hasCatalog && (!conceptId(node.catalogId) || kind === "group"))
      add(`${path}.catalogId`, "Budget catalog identity is invalid");
    const section = typeof node.catalogId === "string" ? node.catalogId.split(".")[0] : "";
    if (
      hasCatalog &&
      purposeSections.has(section) &&
      type !== undefined &&
      (section === "income") !== (type === "income")
    )
      add(`${path}.catalogId`, "Budget catalog purpose must retain income/spending classification");
    if (
      hasPlanning &&
      (kind !== "group" ||
        !planning.has(node.planningGroup) ||
        planning.get(node.planningGroup).type !== type)
    )
      add(`${path}.planningGroup`, "Budget planning group must retain financial classification");
    if (
      (hasCatalog || hasPlanning) !== own(node, "catalogLabelMode") ||
      (own(node, "catalogLabelMode") && !["default", "custom"].includes(node.catalogLabelMode))
    )
      add(
        `${path}.catalogLabelMode`,
        "Budget catalog labels require an explicit default/custom mode"
      );
  };
  for (const [year, yearData] of Object.entries(object(config?.years) ? config.years : {})) {
    if (!object(yearData)) continue;
    const path = `years.${year}`;
    for (const [gi, group] of (Array.isArray(yearData.groups) ? yearData.groups : []).entries()) {
      nodeMetadata(group, `${path}.groups.${gi}`, "group", group?.type);
      for (const [ci, category] of (Array.isArray(group?.categories)
        ? group.categories
        : []
      ).entries()) {
        nodeMetadata(category, `${path}.groups.${gi}.categories.${ci}`, "category", group?.type);
        for (const [ii, item] of (Array.isArray(category?.items) ? category.items : []).entries())
          nodeMetadata(
            item,
            `${path}.groups.${gi}.categories.${ci}.items.${ii}`,
            "item",
            group?.type
          );
      }
    }
    if (
      own(yearData, "financialOrder") &&
      (!Array.isArray(yearData.financialOrder) ||
        yearData.financialOrder.some((id) => !stableId(id)) ||
        new Set(yearData.financialOrder).size !== yearData.financialOrder.length)
    )
      add(`${path}.financialOrder`, "Budget financial order requires unique stable source IDs");
    if (!own(yearData, "catalogLineage")) continue;
    const lineage = yearData.catalogLineage;
    if (
      !object(lineage) ||
      lineage.schemaVersion !== 1 ||
      lineage.catalogVersion !== BUDGET_CATALOG_VERSION ||
      !stableId(lineage.mappingId) ||
      !Array.isArray(lineage.sourceGroups) ||
      !Array.isArray(lineage.assignments) ||
      !Array.isArray(yearData.financialOrder)
    ) {
      add(`${path}.catalogLineage`, "Budget catalog lineage is invalid");
      continue;
    }
    const originals = new Map();
    const ids = new Set();
    let valid = true;
    const sourceNode = (node) => {
      if (
        !object(node) ||
        !stableId(node.id) ||
        ids.has(node.id) ||
        typeof node.name !== "string" ||
        !node.name.trim()
      ) {
        valid = false;
        return false;
      }
      ids.add(node.id);
      return true;
    };
    for (const group of lineage.sourceGroups) {
      if (
        !sourceNode(group) ||
        !["income", "expense", "discretionary", "savings"].includes(group.type) ||
        !Array.isArray(group.categories)
      ) {
        valid = false;
        continue;
      }
      for (const category of group.categories) {
        if (!sourceNode(category) || !Array.isArray(category.items)) {
          valid = false;
          continue;
        }
        for (const item of category.items) {
          if (!sourceNode(item)) continue;
          originals.set(item.id, { groupId: group.id, categoryId: category.id });
        }
      }
    }
    const mapped = new Set();
    for (const row of lineage.assignments) {
      const source = object(row) ? originals.get(row.itemId) : null;
      if (
        !source ||
        mapped.has(row.itemId) ||
        source.groupId !== row.sourceGroupId ||
        source.categoryId !== row.sourceCategoryId ||
        row.destinationGroupId !== source.groupId ||
        !stableId(row.destinationCategoryId) ||
        (row.catalogId !== null && !conceptId(row.catalogId))
      ) {
        valid = false;
        continue;
      }
      mapped.add(row.itemId);
    }
    if (
      mapped.size !== originals.size ||
      JSON.stringify([...originals.keys()]) !== JSON.stringify(yearData.financialOrder)
    )
      valid = false;
    if (!valid)
      add(
        `${path}.catalogLineage`,
        "Budget catalog lineage must represent every source item exactly once"
      );
  }
  return issues;
}
