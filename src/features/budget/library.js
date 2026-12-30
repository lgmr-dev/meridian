import {
  BUDGET_COMPATIBLE_CATALOG,
  BUDGET_PLANNING_GROUPS,
  getBudgetCatalogLabel,
  getBudgetCatalogTagOptions,
  getBudgetItemLabel,
  getCanonicalBudgetCatalogId,
  reclassifyBudgetCatalogNode,
} from "./catalog";
import { makeLegacyBudgetId } from "./legacyIdentity";
import { budgetMergeTieKey } from "./mergeOrder";
import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";
import { setRecordValue } from "../../utils/safeRecord";
import {
  applyBudgetDeletionBarriers,
  mergeBudgetRowDeletions,
  observeBudgetDeletionRelations,
  authorBudgetDeletionEvent,
  mergeBudgetDeletionEvents,
} from "./deletion";

const clone = (value) => JSON.parse(JSON.stringify(value));
const compare = (a, b) => {
  const left = budgetMergeTieKey(a),
    right = budgetMergeTieKey(b);
  return left < right ? -1 : left > right ? 1 : 0;
};
const builtinDefinitions = [
  ...BUDGET_PLANNING_GROUPS.map(({ id, type }) => ({
    id: `builtin:group:${id}`,
    kind: "group",
    type,
    planningGroup: id,
    name: getBudgetCatalogLabel({ planningGroup: id, catalogLabelMode: "default" }),
    catalogLabelMode: "default",
    builtin: true,
  })),
  {
    id: "builtin:group:expenses",
    kind: "group",
    name: "Expenses",
    type: "expense",
    localizedNames: { en: "Expenses", "pt-BR": "Despesas" },
    builtin: true,
  },
  ...["category", "item"].flatMap((kind) =>
    BUDGET_COMPATIBLE_CATALOG.map((entry) => ({
      id: `builtin:${kind}:${entry.id}`,
      kind,
      catalogId: entry.id,
      financialType: entry.type,
      name: getBudgetCatalogLabel({ catalogId: entry.id, catalogLabelMode: "default" }),
      catalogLabelMode: "default",
      builtin: true,
    }))
  ),
];
const builtins = new Map(builtinDefinitions.map((definition) => [definition.id, definition]));

export function isBudgetLibraryBuiltinId(id, kind) {
  const definition = builtins.get(id);
  return Boolean(definition && (!kind || definition.kind === kind));
}

export function getBudgetLibraryDefinition(config, id) {
  return builtins.get(id) || config?.catalogLibrary?.definitions?.find((entry) => entry.id === id);
}

export function getBudgetLibraryPurposeId(id) {
  if (typeof id !== "string") return id;
  const match = /^builtin:(?:item|category):(.+)$/.exec(id);
  return match ? `builtin:category:${getCanonicalBudgetCatalogId(match[1]) || match[1]}` : id;
}

export function getBudgetLibraryFinancialType(definition) {
  return (
    definition?.financialType ||
    (definition?.type ? (definition.type === "income" ? "income" : "expense") : null)
  );
}

export function reclassifyBudgetLibraryNode(config, node, type, timestamp) {
  const adjusted = reclassifyBudgetCatalogNode(node, type, timestamp);
  const meaning = getBudgetLibraryFinancialType(
    getBudgetLibraryDefinition(config, adjusted.libraryDefinitionId)
  );
  if (!meaning || meaning === (type === "income" ? "income" : "expense")) return adjusted;
  const result = { ...adjusted, updatedAt: timestamp };
  delete result.libraryDefinitionId;
  return result;
}

export function mergeBudgetLibrary(current, incoming) {
  if (current === undefined && incoming === undefined) return undefined;
  const definitions = new Map();
  for (const entry of [...(current?.definitions || []), ...(incoming?.definitions || [])]) {
    const previous = definitions.get(entry.id);
    if (
      previous &&
      (previous.kind !== entry.kind ||
        previous.type !== entry.type ||
        (previous.financialType &&
          entry.financialType &&
          previous.financialType !== entry.financialType) ||
        (previous.originKey && entry.originKey && previous.originKey !== entry.originKey))
    )
      throw new TypeError("Conflicting Budget library definition identity");
    const before = isoTimestampMicroseconds(previous?.deletedAt || previous?.updatedAt);
    const after = isoTimestampMicroseconds(entry.deletedAt || entry.updatedAt);
    if (
      !previous ||
      (entry.deletedAt && !previous.deletedAt) ||
      (Boolean(entry.deletedAt) === Boolean(previous.deletedAt) &&
        (after > before || (after === before && compare(entry, previous) > 0)))
    )
      definitions.set(entry.id, clone(entry));
    for (const field of ["financialType", "originKey"])
      if (previous?.[field] || entry[field])
        definitions.get(entry.id)[field] = previous?.[field] || entry[field];
  }
  return { version: 1, definitions: [...definitions.values()].sort((a, b) => compare(a.id, b.id)) };
}

export function getBudgetLibraryView(config) {
  const persistedDefinitions = new Set(
    (config.catalogLibrary?.definitions || []).map((entry) => entry.id)
  );
  const definitions = new Map(builtinDefinitions.map((definition) => [definition.id, definition]));
  for (const definition of config.catalogLibrary?.definitions || [])
    definitions.set(definition.id, definition);
  const placements = [];
  const byNode = new Map();
  const discover = (year, kind, node, ancestors, financialType) => {
    let definitionId = node.libraryDefinitionId;
    if (!definitionId) {
      const builtin =
        kind === "group"
          ? `builtin:group:${node.planningGroup}`
          : `builtin:${kind}:${node.catalogId}`;
      if (node.catalogLabelMode === "default" && isBudgetLibraryBuiltinId(builtin, kind)) {
        definitionId = builtin;
      } else {
        const parentMeaning = ancestors.map((ancestor) =>
          ancestor.catalogId
            ? ["catalog", ancestor.catalogId]
            : ancestor.planningGroup
              ? ["planning", ancestor.planningGroup]
              : ["custom", ancestor.name]
        );
        const originKey = JSON.stringify([kind, financialType, ...parentMeaning, node.name]);
        definitionId = `custom:${makeLegacyBudgetId("library", originKey)}:${makeLegacyBudgetId("key", originKey.split("").reverse().join(""))}`;
        const existing = definitions.get(definitionId);
        if (existing && existing.originKey !== originKey)
          throw new TypeError("Conflicting Budget library origin identity");
        if (!existing)
          definitions.set(definitionId, {
            id: definitionId,
            kind,
            name: node.name,
            originKey,
            ...(kind === "group" ? { type: financialType } : {}),
            financialType: financialType === "income" ? "income" : "expense",
            ...(node.localizedNames
              ? {
                  localizedNames:
                    kind === "item"
                      ? {
                          en: getBudgetItemLabel(ancestors[1], node, "en"),
                          "pt-BR": getBudgetItemLabel(ancestors[1], node, "pt-BR"),
                        }
                      : clone(node.localizedNames),
                }
              : {}),
            updatedAt: "1970-01-01T00:00:00.000Z",
          });
      }
    }
    const definition = definitions.get(definitionId);
    const retired = Boolean(definition?.retired);
    const parents = ancestors.map((ancestor) => byNode.get(ancestor));
    const hidden = Boolean(node.tableHidden || retired || parents.some((entry) => entry?.hidden));
    const archived = Boolean(
      node.archived || retired || hidden || parents.some((entry) => entry?.archived)
    );
    const placement = {
      year,
      kind,
      id: node.id,
      definitionId,
      node,
      hidden,
      archived,
      sourceArchived: Boolean(node.archived || parents.some((entry) => entry?.sourceArchived)),
      retired,
      groupId: kind === "group" ? node.id : ancestors[0]?.id,
      categoryId: kind === "category" ? node.id : kind === "item" ? ancestors[1]?.id : null,
    };
    placements.push(placement);
    byNode.set(node, placement);
  };
  for (const [year, data] of Object.entries(config.years || {}))
    for (const group of data.groups || []) {
      discover(year, "group", group, [], group.type);
      for (const category of group.categories || []) {
        discover(year, "category", category, [group], group.type);
        for (const item of category.items || [])
          discover(year, "item", item, [group, category], group.type);
      }
    }
  for (const definition of definitions.values())
    if (!definition.builtin && !persistedDefinitions.has(definition.id)) {
      const usages = placements.filter((entry) => entry.definitionId === definition.id);
      if (usages.length && usages.every((entry) => entry.sourceArchived)) definition.retired = true;
    }
  for (const entry of placements) {
    const group =
      entry.kind !== "group"
        ? placements.find(
            (parent) =>
              parent.year === entry.year && parent.kind === "group" && parent.id === entry.groupId
          )
        : null;
    const category =
      entry.kind === "item"
        ? placements.find(
            (parent) =>
              parent.year === entry.year &&
              parent.kind === "category" &&
              parent.id === entry.categoryId
          )
        : null;
    entry.retired = Boolean(definitions.get(entry.definitionId)?.retired);
    entry.hidden = Boolean(
      entry.node.tableHidden || entry.retired || group?.hidden || category?.hidden
    );
    entry.archived = Boolean(entry.sourceArchived || entry.hidden);
  }
  return { definitions: [...definitions.values()], placements };
}

export function prepareBudgetLibrary(config, { years } = {}) {
  const next = clone(config);
  const view = getBudgetLibraryView(next);
  next.catalogLibrary = {
    version: 1,
    definitions: view.definitions.filter((entry) => !entry.builtin),
  };
  for (const placement of view.placements)
    if (
      (!years || years.map(String).includes(placement.year)) &&
      !placement.node.libraryDefinitionId
    ) {
      placement.node.libraryDefinitionId = placement.definitionId;
    }
  return next;
}

function nodesForYear(config, year) {
  return getBudgetLibraryView(config).placements.filter((entry) => entry.year === String(year));
}

function definitionFields(definition, kind = definition.kind) {
  const fields = { name: definition.name, libraryDefinitionId: definition.id };
  if (definition.catalogId && kind !== "group")
    Object.assign(fields, { catalogId: definition.catalogId, catalogLabelMode: "default" });
  if (definition.planningGroup && kind === "group")
    Object.assign(fields, { planningGroup: definition.planningGroup, catalogLabelMode: "default" });
  if (definition.localizedNames) fields.localizedNames = clone(definition.localizedNames);
  if (definition.builtin && definition.kind !== kind && !fields.catalogLabelMode)
    fields.localizedNames = Object.fromEntries(
      ["en", "pt-BR"].map((locale) => [locale, getBudgetCatalogLabel(definition, locale)])
    );
  if (!definition.builtin && !fields.localizedNames)
    fields.localizedNames = { en: definition.name, "pt-BR": definition.name };
  return fields;
}

export function renameBudgetLibraryPlacement(
  config,
  { year, kind, id, name },
  { timestamp, createId, initialName }
) {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  const view = getBudgetLibraryView(config);
  const placement = view.placements.find(
    (entry) => entry.year === String(year) && entry.kind === kind && entry.id === id
  );
  if (!placement || !trimmed) return null;
  const category =
    kind === "item"
      ? view.placements.find(
          (entry) =>
            entry.year === String(year) &&
            entry.kind === "category" &&
            entry.id === placement.categoryId
        )?.node
      : null;
  const displayedName =
    initialName ??
    (kind === "item"
      ? getBudgetItemLabel(category, placement.node, "en")
      : getBudgetCatalogLabel(placement.node, "en"));
  if (displayedName.trim() === trimmed) return config;
  if (
    [...trimmed].length > 200 ||
    [...trimmed].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
    )
  )
    return null;
  if (
    config.schemaVersion !== 2 &&
    (kind === "group" || kind === "category") &&
    !placement.node.name?.trim() &&
    !placement.node.libraryDefinitionId
  ) {
    const next = clone(config);
    const target = nodesForYear(next, year).find(
      (entry) => entry.kind === kind && entry.id === id
    ).node;
    target.name = trimmed;
    target.updatedAt = timestamp;
    return next;
  }
  const definitionId = `custom:${createId()}`;
  if (
    !/^custom:[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(definitionId) ||
    view.definitions.some((definition) => definition.id === definitionId)
  ) {
    throw new TypeError("Conflicting Budget library definition identity");
  }
  const next = prepareBudgetLibrary(config, { years: [year] });
  const target = nodesForYear(next, year).find(
    (entry) => entry.kind === kind && entry.id === id
  ).node;
  next.catalogLibrary.definitions.push({
    id: definitionId,
    kind,
    name: trimmed,
    updatedAt: timestamp,
    ...(kind === "group" ? { type: target.type } : {}),
    financialType:
      view.placements.find(
        (entry) =>
          entry.year === String(year) && entry.kind === "group" && entry.id === placement.groupId
      )?.node.type === "income"
        ? "income"
        : "expense",
  });
  target.libraryDefinitionId = definitionId;
  target.updatedAt = timestamp;
  delete target.catalogId;
  delete target.planningGroup;
  delete target.catalogLabelMode;
  if (kind === "item") target.localizedNames = { en: trimmed, "pt-BR": trimmed };
  else {
    target.name = trimmed;
    delete target.localizedNames;
  }
  return next;
}

export function addBudgetLibraryPlacement(
  config,
  { year, kind, definitionId, parentId, customName, type },
  { timestamp, createId, isReserved = () => false }
) {
  const data = config.years?.[String(year)];
  if (!data || !["group", "category", "item"].includes(kind)) return null;
  const next = prepareBudgetLibrary(config, { years: [year] });
  let definition = getBudgetLibraryDefinition(next, definitionId);
  if (customName !== undefined) {
    const name = String(customName).trim();
    if (
      !name ||
      [...name].length > 200 ||
      (kind === "group" && !["income", "expense", "discretionary"].includes(type))
    )
      return null;
    definition = {
      id: `custom:${createId()}`,
      kind,
      name,
      updatedAt: timestamp,
      ...(kind === "group" ? { type } : {}),
    };
    next.catalogLibrary.definitions.push(definition);
  }
  if (!definition || definition.retired || definition.deletedAt) return null;
  const placements = nodesForYear(next, year);
  const parent = placements.find(
    (entry) => entry.id === parentId && entry.kind === (kind === "category" ? "group" : "category")
  );
  if (kind !== "group" && (!parent || parent.hidden || parent.archived)) return null;
  const group =
    kind === "category"
      ? parent?.node
      : placements.find((entry) => entry.kind === "group" && entry.id === parent?.groupId)?.node;
  const groupType = kind === "group" ? type || definition.type : group?.type;
  if (kind === "group" && !["income", "expense", "discretionary", "savings"].includes(groupType))
    return null;
  if (
    getBudgetLibraryFinancialType(definition) &&
    (groupType === "income" ? "income" : "expense") !== getBudgetLibraryFinancialType(definition)
  )
    return null;
  if (customName !== undefined)
    definition.financialType = groupType === "income" ? "income" : "expense";
  const destination =
    kind === "group"
      ? next.years[String(year)].groups
      : kind === "category"
        ? parent.node.categories
        : parent.node.items;
  const node = {
    id: createId(),
    ...definitionFields(definition, kind),
    order: destination.length,
    updatedAt: timestamp,
  };
  const makeAlias = (item) => {
    const names = new Set(
      placements.filter((entry) => entry.kind === "item").map((entry) => entry.node.name)
    );
    item.name = `${[...item.name].slice(0, 140).join("")} [${item.id}]`;
    if (names.has(item.name) || isReserved(next.years[String(year)], item.name))
      throw new TypeError("Conflicting Budget library posting identity");
  };
  if (kind === "group") {
    Object.assign(node, { type: groupType, categories: [] });
    if (definition.type && definition.type !== groupType) {
      delete node.planningGroup;
      delete node.catalogLabelMode;
    }
  }
  if (kind === "category") {
    node.items = [];
    if (definition.catalogId) {
      const itemDefinition = getBudgetLibraryDefinition(
        next,
        `builtin:item:${definition.catalogId}`
      );
      const item = {
        id: createId(),
        ...definitionFields(itemDefinition),
        order: 0,
        updatedAt: timestamp,
      };
      makeAlias(item);
      node.items.push(item);
    }
  }
  if (kind === "item") makeAlias(node);
  destination.push(node);
  return { config: next, id: node.id, definitionId: definition.id };
}

export function setBudgetLibraryPlacementVisible(config, { year, kind, id, visible }, timestamp) {
  const next = prepareBudgetLibrary(config, { years: [year] });
  const placements = nodesForYear(next, year);
  const placement = placements.find((entry) => entry.id === id && entry.kind === kind);
  if (!placement || (visible && placement.retired)) return null;
  const targets = visible
    ? placements.filter(
        (entry) =>
          entry === placement ||
          (entry.kind === "group" && entry.id === placement.groupId) ||
          (entry.kind === "category" && entry.id === placement.categoryId)
      )
    : [placement];
  if (visible && targets.some((entry) => entry.retired)) return null;
  let changed = false;
  for (const { node } of targets)
    if (Boolean(node.tableHidden) !== !visible) {
      Object.assign(node, { tableHidden: !visible, updatedAt: timestamp });
      changed = true;
    }
  return changed ? next : config;
}

export function setBudgetLibraryDefinitionRetired(config, id, retired, timestamp) {
  const next = prepareBudgetLibrary(config);
  const definition = next.catalogLibrary.definitions.find((entry) => entry.id === id);
  if (!definition || definition.deletedAt) return null;
  Object.assign(definition, { retired, updatedAt: timestamp });
  return next;
}

export function getBudgetLibraryHiddenIds(config, year) {
  const placements = nodesForYear(config, year);
  return {
    groups: new Set(
      placements.filter((entry) => entry.kind === "group" && entry.hidden).map((entry) => entry.id)
    ),
    categories: new Set(
      placements
        .filter((entry) => entry.kind === "category" && entry.hidden)
        .map((entry) => entry.id)
    ),
    items: new Set(
      placements.filter((entry) => entry.kind === "item" && entry.hidden).map((entry) => entry.id)
    ),
  };
}

export function getBudgetLibraryUnavailableItemIds(config, year) {
  return new Set(
    nodesForYear(config, year)
      .filter((entry) => entry.kind === "item" && entry.archived)
      .map((entry) => entry.id)
  );
}

export function getBudgetLibraryTagOptions(config, year, lang = "en") {
  if (!config._budgetDataset && !config.catalogLibrary)
    return getBudgetCatalogTagOptions(config.years?.[String(year)], lang);
  return getBudgetCatalogTagOptions(
    config.years?.[String(year)],
    lang,
    getBudgetLibraryUnavailableItemIds(config, year)
  );
}

export function getBudgetLibraryUsageSignature(config, id) {
  const view = getBudgetLibraryView(config);
  const direct = view.placements.filter((entry) => entry.definitionId === id);
  const affected = view.placements.filter((entry) =>
    direct.some(
      (parent) =>
        parent.year === entry.year &&
        (parent === entry ||
          (parent.kind === "group" && parent.id === entry.groupId) ||
          (parent.kind === "category" && parent.id === entry.categoryId))
    )
  );
  return JSON.stringify([
    config._budgetDataset?.id || null,
    view.definitions.find((entry) => entry.id === id),
    affected
      .map((entry) => [
        entry.year,
        config.years[entry.year].incarnationId || null,
        entry.kind,
        entry.id,
        entry.node.updatedAt || null,
        entry.hidden,
        entry.archived,
      ])
      .sort(compare),
  ]);
}

function deletionImpact(config, direct, definition = null) {
  const view = getBudgetLibraryView(config);
  const affected = view.placements.filter((entry) =>
    direct.some(
      (parent) =>
        parent.year === entry.year &&
        (parent.id === entry.id ||
          (parent.kind === "group" && parent.id === entry.groupId) ||
          (parent.kind === "category" && parent.id === entry.categoryId))
    )
  );
  const years = [...new Set(affected.map((entry) => entry.year))].sort();
  let transactionCount = 0,
    manualEntryCount = 0,
    staticCellCount = 0;
  const financial = years.map((year) => {
    const data = config.years[year];
    const items = new Set(
      affected
        .filter((entry) => entry.year === year && entry.kind === "item")
        .map((entry) => entry.id)
    );
    const values = Object.entries(data.valueItemIds || {})
      .filter(([, id]) => items.has(id))
      .map(([label, id]) => {
        const cells = data.values?.[label];
        staticCellCount += Array.isArray(cells) ? cells.length : 0;
        return [label, id, cells ?? null, data.staticValueMeta?.[label] ?? null];
      });
    const months = Object.entries(data.months || {}).map(([month, record]) => {
      const transactions = (record.transactions || []).filter((tx) => items.has(tx.tagItemId));
      const manual = Object.entries(record.manualEntryItemIds || {})
        .filter(([, id]) => items.has(id))
        .map(([label, id]) => {
          if (Object.hasOwn(record.manualEntries || {}, label)) manualEntryCount++;
          return [
            label,
            id,
            record.manualEntries?.[label] ?? null,
            record.manualEntryMeta?.[label] ?? null,
          ];
        });
      transactionCount += transactions.length;
      return [month, transactions, manual];
    });
    return [
      year,
      data.incarnationId ?? null,
      data.incarnationCreatedAt ?? null,
      data.type,
      values,
      months,
    ];
  });
  const rows = affected.map((entry) => ({
    year: entry.year,
    kind: entry.kind,
    id: entry.id,
    label: entry.node.name,
  }));
  return {
    signature: budgetMergeTieKey([
      config._budgetDataset?.id ?? null,
      config.replacementId ?? null,
      config.replacementCreatedAt ?? null,
      definition,
      affected.map((entry) => [entry.year, entry.kind, entry.node]).sort(compare),
      financial,
      (config.tagHealthWarnings || []).filter((warning) => years.includes(String(warning.year))),
    ]),
    rows,
    years,
    rowCount: rows.length,
    itemCount: affected.filter((entry) => entry.kind === "item").length,
    transactionCount,
    manualEntryCount,
    staticCellCount,
  };
}

export function getBudgetLibraryPlacementImpact(config, { year, kind, id }) {
  const direct = getBudgetLibraryView(config).placements.filter(
    (entry) => entry.year === String(year) && entry.kind === kind && entry.id === id
  );
  return direct.length ? deletionImpact(config, direct) : null;
}

export function getBudgetLibraryDefinitionUsesImpact(config, year, definitionId) {
  const id = getBudgetLibraryPurposeId(definitionId);
  const direct = getBudgetLibraryView(config).placements.filter(
    (entry) => entry.year === String(year) && getBudgetLibraryPurposeId(entry.definitionId) === id
  );
  return direct.length ? deletionImpact(config, direct) : null;
}

export function getBudgetLibraryDefinitionImpact(config, id) {
  const view = getBudgetLibraryView(config);
  const definition = view.definitions.find((entry) => entry.id === id);
  if (!definition || definition.builtin || definition.deletedAt) return null;
  return {
    ...deletionImpact(
      config,
      view.placements.filter((entry) => entry.definitionId === id),
      definition
    ),
    definitionId: id,
  };
}

function deleteImpact(config, impact, { timestamp, expectedImpact }, definitionId = null) {
  if (!impact || expectedImpact !== impact.signature) return null;
  const next = prepareBudgetLibrary(config, { years: impact.years });
  const observed = observeBudgetDeletionRelations(next);
  for (const year of impact.years) next.years[year] = observed.years[year];
  const event = authorBudgetDeletionEvent(
    next,
    impact,
    definitionId,
    timestamp,
    globalThis.crypto.randomUUID()
  );
  next.deletionEvents = mergeBudgetDeletionEvents(next.deletionEvents, [event]);
  const view = getBudgetLibraryView(next);
  const nodes = new Map(
    view.placements.map((entry) => [`${entry.year}/${entry.kind}/${entry.id}`, entry.node])
  );
  const deletions = new Map();
  const transactionIds = new Map();
  for (const year of impact.years) {
    const byItem = new Map();
    for (const month of Object.values(next.years[year].months || {}))
      for (const tx of month.transactions || []) {
        if (!byItem.has(tx.tagItemId)) byItem.set(tx.tagItemId, []);
        byItem.get(tx.tagItemId).push(tx.id);
      }
    transactionIds.set(year, byItem);
    deletions.set(year, {});
  }
  for (const row of impact.rows) {
    const data = next.years[row.year];
    const node = nodes.get(`${row.year}/${row.kind}/${row.id}`);
    const record = {
      kind: row.kind,
      deletedAt: timestamp,
      causeIds: [event.id],
      ...(row.kind === "item" ? { alias: node.name } : {}),
    };
    if (row.kind === "item") {
      record.transactionIds = transactionIds.get(row.year).get(row.id) || [];
    }
    setRecordValue(deletions.get(row.year), row.id, record);
    data.schemaTombstones ||= {};
    setRecordValue(data.schemaTombstones, row.id, timestamp);
  }
  for (const [year, barriers] of deletions)
    next.years[year].rowDeletionTombstones = mergeBudgetRowDeletions(
      next.years[year].rowDeletionTombstones,
      barriers
    );
  if (definitionId)
    Object.assign(
      next.catalogLibrary.definitions.find((entry) => entry.id === definitionId),
      { deletedAt: timestamp, retired: true, updatedAt: timestamp }
    );
  applyBudgetDeletionBarriers(next);
  return { config: next, ...impact, deleted: true };
}

export function deleteBudgetLibraryPlacement(config, request, options) {
  return deleteImpact(config, getBudgetLibraryPlacementImpact(config, request), options);
}

export function deleteBudgetLibraryDefinitionUses(config, year, id, options) {
  return deleteImpact(config, getBudgetLibraryDefinitionUsesImpact(config, year, id), options);
}

export function deleteBudgetLibraryDefinition(config, id, options) {
  return deleteImpact(config, getBudgetLibraryDefinitionImpact(config, id), options, id);
}
