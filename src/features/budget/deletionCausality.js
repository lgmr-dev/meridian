import { budgetMergeTieKey } from "./mergeOrder";
import { getBudgetLibraryView } from "./library";

const clone = (value) => JSON.parse(JSON.stringify(value));
const key = budgetMergeTieKey;
const rowObservationKey = ({ alias: _alias, ...relation }) => key(relation);
const epoch = "1970-01-01T00:00:00.000Z";
const sameGeneration = (a, b) =>
  (a.incarnationId ?? null) === (b.incarnationId ?? null) &&
  (a.incarnationCreatedAt ?? null) === (b.incarnationCreatedAt ?? null);
const ordered = (values) =>
  [...new Map(values.map((value) => [key(value), value])).entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, value]) => value);

export class BudgetDeletionConflict extends TypeError {}

export function mergeBudgetDeletionEvents(...sources) {
  const events = new Map();
  for (const source of sources)
    for (const event of source || []) {
      const prior = events.get(event.id);
      if (prior && key(prior) !== key(event))
        throw new BudgetDeletionConflict("Conflicting Budget deletion event identity");
      events.set(event.id, event);
    }
  return ordered([...events.values()]);
}

export function rebindBudgetDeletionEvents(config, sourceYears, createId) {
  const remapped = new Map();
  config.deletionEvents = (config.deletionEvents || []).map((event) => {
    const next = clone(event);
    let changed = false;
    const adopt = (context) => {
      const before = sourceYears[context.year];
      const after = config.years?.[context.year];
      if (!before || !after || !sameGeneration(context, before) || sameGeneration(before, after))
        return;
      context.incarnationId = after.incarnationId ?? null;
      context.incarnationCreatedAt = after.incarnationCreatedAt ?? null;
      changed = true;
    };
    if (next.scope.kind === "rows") adopt(next.scope);
    next.contexts.forEach(adopt);
    if (changed) {
      next.id = createId();
      remapped.set(event.id, next.id);
    }
    return next;
  });
  if (!config.deletionEvents.length) delete config.deletionEvents;
  else config.deletionEvents = ordered(config.deletionEvents);
  for (const data of Object.values(config.years || {}))
    for (const barrier of Object.values(data.rowDeletionTombstones || {}))
      if (barrier.causeIds)
        barrier.causeIds = ordered(barrier.causeIds.map((id) => remapped.get(id) || id));
  return config;
}

export function budgetDeletionRelations(data, definitions = new Map()) {
  const rows = [...(data.deletionRelations?.rows || [])];
  const visit = (node, kind, parentId) => {
    if (typeof node.id !== "string") return;
    rows.push({
      id: node.id,
      kind,
      parentId,
      definitionId: node.libraryDefinitionId ?? definitions.get(node) ?? null,
      updatedAt: node.updatedAt || epoch,
      alias: kind === "item" ? node.name : null,
    });
    for (const category of node.categories || []) visit(category, "category", node.id);
    for (const item of node.items || []) visit(item, "item", node.id);
  };
  for (const group of data.groups || []) visit(group, "group", null);
  const transactions = [...(data.deletionRelations?.transactions || [])];
  if (data.type === "dynamic")
    for (const month of Object.values(data.months || {}))
      for (const tx of month.transactions || [])
        if (typeof tx.id === "string")
          transactions.push({
            id: tx.id,
            itemId: tx.tagItemId ?? null,
            updatedAt: tx.updatedAt || tx.updated_at || tx.last_modified_at || tx.created || epoch,
          });
  return { version: 1, rows: ordered(rows), transactions: ordered(transactions) };
}

export function budgetDeletionDefinitionIds(config) {
  return new Map(
    getBudgetLibraryView(config).placements.map((entry) => [entry.node, entry.definitionId])
  );
}

export function observeBudgetDeletionRelations(config, ...sources) {
  sources = sources.filter(
    (source) =>
      (source.replacementId ?? null) === (config.replacementId ?? null) &&
      (source.replacementCreatedAt ?? null) === (config.replacementCreatedAt ?? null)
  );
  const next = clone(config);
  const definitions = budgetDeletionDefinitionIds(next);
  const sourceDefinitions = new Map(
    sources.map((source) => [source, budgetDeletionDefinitionIds(source)])
  );
  const events = mergeBudgetDeletionEvents(
    config.deletionEvents,
    ...sources.map((s) => s.deletionEvents)
  );
  if (events.length) next.deletionEvents = clone(events);
  for (const [year, data] of Object.entries(next.years || {})) {
    if (
      sources.length >= 2 &&
      sources.every((source) => source.years?.[year] && key(source.years[year]) === key(data))
    )
      continue;
    const relations = budgetDeletionRelations(data, definitions);
    const observations = [];
    for (const source of sources) {
      const prior = source.years?.[year];
      if (!prior || !sameGeneration(data, prior)) continue;
      const observed = budgetDeletionRelations(prior, sourceDefinitions.get(source));
      if (prior.type !== data.type || data.type === "static") observed.transactions = [];
      observations.push(observed);
    }
    if (data.type === "static") relations.transactions = [];
    if (
      !data.deletionRelations &&
      observations.length >= 2 &&
      sources.every((source) => !source.years?.[year]?.deletionRelations) &&
      observations.every((observed) => key(observed) === key(relations))
    )
      continue;
    for (const observed of observations) {
      relations.rows.push(...observed.rows);
      relations.transactions.push(...observed.transactions);
    }
    data.deletionRelations = {
      version: 1,
      rows: ordered(relations.rows),
      transactions: data.type === "dynamic" ? ordered(relations.transactions) : [],
    };
  }
  return next;
}

export function authorBudgetDeletionEvent(config, impact, definitionId, timestamp, id) {
  const contexts = [];
  const years = definitionId ? Object.keys(config.years || {}) : impact.years;
  for (const year of years) {
    const data = config.years[year];
    const selected = new Set(impact.rows.filter((row) => row.year === year).map((row) => row.id));
    const selectedTransactions = new Set(
      Object.values(data.months || {}).flatMap((month) =>
        (month.transactions || []).filter((tx) => selected.has(tx.tagItemId)).map((tx) => tx.id)
      )
    );
    const relations = budgetDeletionRelations(data);
    contexts.push({
      year,
      incarnationId: data.incarnationId ?? null,
      incarnationCreatedAt: data.incarnationCreatedAt ?? null,
      type: data.type,
      preserveRows: relations.rows.filter((row) => !selected.has(row.id)),
      preserveTransactions: relations.transactions.filter((tx) => !selectedTransactions.has(tx.id)),
    });
  }
  const year = impact.years[0];
  const data = config.years[year];
  return {
    id,
    deletedAt: timestamp,
    scope: definitionId
      ? { kind: "definition", definitionId }
      : {
          kind: "rows",
          year,
          incarnationId: data.incarnationId ?? null,
          incarnationCreatedAt: data.incarnationCreatedAt ?? null,
          targets: ordered(impact.rows.map(({ kind, id: rowId }) => ({ kind, id: rowId }))),
        },
    contexts: ordered(contexts),
  };
}

export function budgetDeletionEventClosures(
  config,
  year,
  data,
  definitions = budgetDeletionDefinitionIds(config)
) {
  const relations = budgetDeletionRelations(data, definitions);
  const results = [];
  for (const event of config.deletionEvents || []) {
    const { scope } = event;
    if (scope.kind === "rows" && (scope.year !== year || !sameGeneration(scope, data))) continue;
    const priorContexts = event.contexts.filter((context) => context.year === year);
    const context = priorContexts.find((entry) => sameGeneration(entry, data));
    if (priorContexts.length && !context) continue;
    const preservedRows = new Set((context?.preserveRows || []).map(rowObservationKey));
    const preservedTransactions = new Set((context?.preserveTransactions || []).map(key));
    const rows = new Map(
      scope.kind === "rows" ? scope.targets.map((target) => [target.id, target.kind]) : []
    );
    const eligibleRows = relations.rows.filter((row) => !preservedRows.has(rowObservationKey(row)));
    let changed;
    do {
      changed = false;
      for (const row of eligibleRows)
        if (
          (scope.kind === "definition" && row.definitionId === scope.definitionId) ||
          rows.has(row.parentId)
        ) {
          if (rows.has(row.id) && rows.get(row.id) !== row.kind)
            throw new BudgetDeletionConflict("Conflicting Budget deletion row kind");
          if (!rows.has(row.id)) {
            rows.set(row.id, row.kind);
            changed = true;
          }
        }
    } while (changed);
    const transactions = new Map();
    if (!context || context.type === data.type)
      for (const tx of relations.transactions)
        if (rows.get(tx.itemId) === "item" && !preservedTransactions.has(key(tx))) {
          if (!transactions.has(tx.itemId)) transactions.set(tx.itemId, new Set());
          transactions.get(tx.itemId).add(tx.id);
        }
    results.push({ event, rows, transactions });
  }
  return results;
}

export function assertUnambiguousLegacyBudgetDeletion(
  data,
  barriers,
  definitions = new Map(),
  effectiveDefinitions = new Map()
) {
  const relations = data.deletionRelations;
  if (!relations) return;
  const legacy = new Set(
    Object.entries(barriers)
      .filter(([, row]) => !row.causeIds?.length)
      .map(([id]) => id)
  );
  const deletedDefinitions = new Set(
    [...definitions.values()].filter((entry) => entry.deletedAt).map((entry) => entry.id)
  );
  if (!legacy.size && !deletedDefinitions.size) return;
  const terminalTransactions = new Set(
    Object.values(barriers).flatMap((row) => row.transactionIds || [])
  );
  const currentRows = new Map();
  const currentDefinitions = new Map();
  const visit = (node, parentId) => {
    currentRows.set(node.id, parentId);
    currentDefinitions.set(
      node.id,
      node.libraryDefinitionId ?? effectiveDefinitions.get(node) ?? null
    );
    for (const child of [...(node.categories || []), ...(node.items || [])]) visit(child, node.id);
  };
  for (const group of data.groups || []) visit(group, null);
  for (const row of relations.rows)
    if (
      (legacy.has(row.parentId) || deletedDefinitions.has(row.definitionId)) &&
      !Object.hasOwn(barriers, row.id) &&
      currentRows.has(row.id) &&
      !legacy.has(currentRows.get(row.id)) &&
      !deletedDefinitions.has(currentDefinitions.get(row.id))
    )
      throw new BudgetDeletionConflict("Historical Budget row deletion scope is ambiguous");
  const currentTransactions = new Map(
    Object.values(data.months || {}).flatMap((month) =>
      (month.transactions || []).map((tx) => [tx.id, tx.tagItemId])
    )
  );
  for (const tx of relations.transactions)
    if (
      legacy.has(tx.itemId) &&
      !terminalTransactions.has(tx.id) &&
      currentTransactions.has(tx.id) &&
      !legacy.has(currentTransactions.get(tx.id))
    )
      throw new BudgetDeletionConflict("Historical Budget transaction deletion scope is ambiguous");
}

export function budgetDeletionCausalityIssues(config, validTimestamp) {
  const issues = [];
  const add = (path) =>
    issues.push({ code: "catalog_library", path, message: "Budget deletion evidence is invalid" });
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const fields = (value, names) =>
    object(value) &&
    Object.keys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name));
  const id = (value) => typeof value === "string" && value.length > 0 && value === value.trim();
  const nullableId = (value) => value === null || id(value);
  const kinds = new Set(["group", "category", "item"]);
  const generation = (value) =>
    (value.incarnationId === null && value.incarnationCreatedAt === null) ||
    (id(value.incarnationId) && validTimestamp(value.incarnationCreatedAt));
  const row = (value) =>
    (fields(value, ["id", "kind", "parentId", "definitionId", "updatedAt"]) ||
      fields(value, ["id", "kind", "parentId", "definitionId", "updatedAt", "alias"])) &&
    id(value.id) &&
    kinds.has(value.kind) &&
    nullableId(value.parentId) &&
    nullableId(value.definitionId) &&
    (value.kind !== "group" || value.parentId === null) &&
    (!Object.hasOwn(value, "alias") ||
      (value.kind === "item"
        ? typeof value.alias === "string" && Boolean(value.alias.trim())
        : value.alias === null)) &&
    validTimestamp(value.updatedAt);
  const tx = (value) =>
    fields(value, ["id", "itemId", "updatedAt"]) &&
    id(value.id) &&
    nullableId(value.itemId) &&
    validTimestamp(value.updatedAt);
  const list = (value, valid) =>
    Array.isArray(value) && value.every(valid) && new Set(value.map(key)).size === value.length;
  const consistentKinds = (values) => {
    const kindsById = new Map();
    for (const value of values) {
      if (kindsById.has(value.id) && kindsById.get(value.id) !== value.kind) return false;
      kindsById.set(value.id, value.kind);
    }
    return true;
  };
  const eventIds = new Set();
  if (config.deletionEvents !== undefined) {
    if (!Array.isArray(config.deletionEvents)) add("deletionEvents");
    else
      for (const [index, event] of config.deletionEvents.entries()) {
        const scope = event?.scope;
        const validScope =
          scope?.kind === "rows"
            ? fields(scope, ["kind", "year", "incarnationId", "incarnationCreatedAt", "targets"]) &&
              typeof scope.year === "string" &&
              /^\d{4}$/.test(scope.year) &&
              generation(scope) &&
              list(
                scope.targets,
                (target) =>
                  fields(target, ["kind", "id"]) && kinds.has(target.kind) && id(target.id)
              ) &&
              scope.targets.length > 0 &&
              consistentKinds(scope.targets)
            : scope?.kind === "definition" &&
              fields(scope, ["kind", "definitionId"]) &&
              id(scope.definitionId) &&
              scope.definitionId.startsWith("custom:");
        if (
          !fields(event, ["id", "deletedAt", "scope", "contexts"]) ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(event.id) ||
          eventIds.has(event.id) ||
          !validTimestamp(event.deletedAt) ||
          !validScope ||
          !list(
            event.contexts,
            (context) =>
              fields(context, [
                "year",
                "incarnationId",
                "incarnationCreatedAt",
                "type",
                "preserveRows",
                "preserveTransactions",
              ]) &&
              typeof context.year === "string" &&
              /^\d{4}$/.test(context.year) &&
              generation(context) &&
              ["static", "dynamic"].includes(context.type) &&
              list(context.preserveRows, row) &&
              consistentKinds(context.preserveRows) &&
              list(context.preserveTransactions, tx)
          ) ||
          new Set(event.contexts?.map((context) => context.year)).size !== event.contexts?.length ||
          (scope?.kind === "rows" &&
            (event.contexts.length !== 1 ||
              event.contexts[0].year !== scope.year ||
              !sameGeneration(event.contexts[0], scope)))
        )
          add(`deletionEvents.${index}`);
        if (typeof event?.id === "string") eventIds.add(event.id);
      }
  }
  for (const [year, data] of Object.entries(config.years || {})) {
    const relations = data?.deletionRelations;
    if (
      relations !== undefined &&
      (!fields(relations, ["version", "rows", "transactions"]) ||
        relations.version !== 1 ||
        !list(relations.rows, row) ||
        !list(relations.transactions, tx))
    )
      add(`years.${year}.deletionRelations`);
    const kindsById = new Map();
    const registerKind = (identity, kind, path) => {
      if (kindsById.has(identity) && kindsById.get(identity) !== kind) add(path);
      kindsById.set(identity, kind);
    };
    const visit = (node, kind) => {
      if (!object(node)) return;
      if (id(node.id)) registerKind(node.id, kind, `years.${year}.groups`);
      for (const [field, childKind] of [
        ["categories", "category"],
        ["items", "item"],
      ])
        if (Array.isArray(node[field])) for (const child of node[field]) visit(child, childKind);
    };
    if (Array.isArray(data?.groups)) for (const group of data.groups) visit(group, "group");
    for (const relation of Array.isArray(relations?.rows) ? relations.rows : []) {
      if (!object(relation)) continue;
      registerKind(relation.id, relation.kind, `years.${year}.deletionRelations.rows`);
    }
    for (const event of Array.isArray(config.deletionEvents) ? config.deletionEvents : []) {
      const scope = event?.scope;
      if (
        scope?.kind === "rows" &&
        scope.year === year &&
        object(data) &&
        sameGeneration(scope, data)
      )
        for (const target of Array.isArray(scope.targets) ? scope.targets : [])
          if (id(target?.id) && kinds.has(target?.kind))
            registerKind(target.id, target.kind, "deletionEvents.scope.targets");
      for (const context of Array.isArray(event?.contexts) ? event.contexts : []) {
        if (
          !object(context) ||
          context.year !== year ||
          !object(data) ||
          !sameGeneration(context, data)
        )
          continue;
        for (const relation of Array.isArray(context.preserveRows) ? context.preserveRows : [])
          if (row(relation))
            registerKind(relation.id, relation.kind, "deletionEvents.contexts.preserveRows");
      }
    }
    for (const [rowId, barrier] of Object.entries(data?.rowDeletionTombstones || {}))
      if (
        barrier?.causeIds !== undefined &&
        (!list(barrier.causeIds, (cause) => id(cause) && eventIds.has(cause)) ||
          !barrier.causeIds.length)
      )
        add(`years.${year}.rowDeletionTombstones.${rowId}.causeIds`);
  }
  return issues;
}
