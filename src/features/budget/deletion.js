import { budgetMergeTieKey } from "./mergeOrder";
import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";
import { getRecordValue, setRecordValue } from "../../utils/safeRecord";
import {
  assertUnambiguousLegacyBudgetDeletion,
  budgetDeletionDefinitionIds,
  budgetDeletionEventClosures,
} from "./deletionCausality";
export {
  observeBudgetDeletionRelations,
  authorBudgetDeletionEvent,
  mergeBudgetDeletionEvents,
} from "./deletionCausality";

const compareIds = (a, b) =>
  budgetMergeTieKey(a) < budgetMergeTieKey(b)
    ? -1
    : budgetMergeTieKey(a) > budgetMergeTieKey(b)
      ? 1
      : 0;

function mergeDeletionRecord(prior, record) {
  if (prior && prior.kind !== record.kind)
    throw new TypeError("Conflicting Budget row deletion identity");
  const before = isoTimestampMicroseconds(prior?.deletedAt);
  const after = isoTimestampMicroseconds(record.deletedAt);
  const incomingWins =
    !prior ||
    after > before ||
    (after === before && budgetMergeTieKey(record) > budgetMergeTieKey(prior));
  const result = { ...(incomingWins ? record : prior) };
  if (result.kind === "item" && !result.alias && (prior?.alias || record.alias))
    result.alias = prior?.alias || record.alias;
  if (prior?.causeIds || record.causeIds)
    result.causeIds = [...new Set([...(prior?.causeIds || []), ...(record.causeIds || [])])].sort(
      compareIds
    );
  if (prior?.transactionIds || record.transactionIds)
    result.transactionIds = [
      ...new Set([...(prior?.transactionIds || []), ...(record.transactionIds || [])]),
    ].sort(compareIds);
  return result;
}

export function mergeBudgetRowDeletions(...sources) {
  const result = {};
  for (const source of sources)
    for (const [id, record] of Object.entries(source || {}))
      setRecordValue(result, id, mergeDeletionRecord(getRecordValue(result, id), record));
  return result;
}

export function isolateBudgetDeletionTransactions(year, ...sources) {
  for (const [id, barrier] of Object.entries(year.rowDeletionTombstones || {})) {
    if (barrier.kind !== "item") continue;
    barrier.transactionIds =
      year.type === "static"
        ? []
        : [
            ...new Set(
              sources
                .filter((source) => source.type === year.type)
                .flatMap(
                  (source) => getRecordValue(source.rowDeletionTombstones, id)?.transactionIds || []
                )
            ),
          ].sort(compareIds);
  }
  return year;
}

export function expandBudgetRowDeletions(
  year,
  barriers,
  definitions = new Map(),
  effectiveDefinitions = new Map()
) {
  const result = mergeBudgetRowDeletions(barriers);
  const visit = (node, kind, inherited) => {
    const own = getRecordValue(result, node.id);
    const deletedAt = definitions.get(
      node.libraryDefinitionId ?? effectiveDefinitions.get(node)
    )?.deletedAt;
    const sources = [
      own?.causeIds?.length ? null : own,
      inherited,
      deletedAt ? { kind, deletedAt } : null,
    ].filter(Boolean);
    if (sources.length) {
      const latest = sources.reduce((a, b) =>
        isoTimestampMicroseconds(a.deletedAt) >= isoTimestampMicroseconds(b.deletedAt) ? a : b
      );
      const record = {
        kind,
        deletedAt: latest.deletedAt,
        ...(kind === "item" ? { alias: node.name } : {}),
      };
      setRecordValue(result, node.id, mergeDeletionRecord(own, record));
    }
    const barrier = getRecordValue(result, node.id)?.causeIds?.length
      ? null
      : getRecordValue(result, node.id);
    for (const child of node.categories || []) visit(child, "category", barrier);
    for (const child of node.items || []) visit(child, "item", barrier);
  };
  for (const group of year.groups || []) visit(group, "group", null);
  return result;
}

export function inheritBudgetDeletionBarriers(config, library) {
  if (!(library?.definitions || []).some((entry) => entry.deletedAt)) return config;
  const next = JSON.parse(JSON.stringify(config));
  const definitions = new Map(library.definitions.map((entry) => [entry.id, entry]));
  for (const event of config.deletionEvents || [])
    if (event.scope.kind === "definition") definitions.delete(event.scope.definitionId);
  const effectiveDefinitions = budgetDeletionDefinitionIds({ ...next, catalogLibrary: library });
  for (const data of Object.values(next.years || {})) {
    assertUnambiguousLegacyBudgetDeletion(
      data,
      data.rowDeletionTombstones || {},
      definitions,
      effectiveDefinitions
    );
    const barriers = expandBudgetRowDeletions(
      data,
      data.rowDeletionTombstones,
      definitions,
      effectiveDefinitions
    );
    if (Object.keys(barriers).length) data.rowDeletionTombstones = barriers;
  }
  return next;
}

export function applyBudgetDeletionBarriers(config) {
  const definitions = new Map(
    (config.catalogLibrary?.definitions || []).map((entry) => [entry.id, entry])
  );
  for (const event of config.deletionEvents || [])
    if (event.scope.kind === "definition") definitions.delete(event.scope.definitionId);
  const effectiveDefinitions = budgetDeletionDefinitionIds(config);
  for (const [year, data] of Object.entries(config.years || {})) {
    const barriers = expandBudgetRowDeletions(
      data,
      data.rowDeletionTombstones,
      definitions,
      effectiveDefinitions
    );
    const liveAliases = new Map(
      (data.groups || []).flatMap((group) =>
        (group.categories || []).flatMap((category) =>
          (category.items || []).map((item) => [item.id, item.name])
        )
      )
    );
    for (const { event, rows, transactions } of budgetDeletionEventClosures(
      config,
      year,
      data,
      effectiveDefinitions
    ))
      for (const [id, kind] of rows) {
        const record = {
          kind,
          deletedAt: event.deletedAt,
          causeIds: [event.id],
          ...(kind === "item" && liveAliases.has(id) ? { alias: liveAliases.get(id) } : {}),
          ...(kind === "item"
            ? { transactionIds: [...(transactions.get(id) || [])].sort(compareIds) }
            : {}),
        };
        setRecordValue(barriers, id, mergeDeletionRecord(getRecordValue(barriers, id), record));
      }
    assertUnambiguousLegacyBudgetDeletion(data, barriers, definitions, effectiveDefinitions);
    if (!Object.keys(barriers).length) continue;
    for (const [id, barrier] of Object.entries(barriers)) {
      if (data.type === "static" && barrier.kind === "item") barrier.transactionIds = [];
      if (barrier.causeIds?.length && barrier.kind === "item") {
        const aliases = (data.deletionRelations?.rows || [])
          .filter((row) => row.id === id && typeof row.alias === "string")
          .map((row) => row.alias)
          .sort(compareIds);
        if (aliases.length) barrier.alias = aliases[aliases.length - 1];
      }
    }
    data.rowDeletionTombstones = barriers;
    const blocked = (id) => typeof id === "string" && Boolean(getRecordValue(barriers, id));
    const itemBlocked = (id) =>
      typeof id === "string" && getRecordValue(barriers, id)?.kind === "item";
    const transactions = new Set(
      Object.values(barriers).flatMap((entry) => entry.transactionIds || [])
    );
    data.groups = (data.groups || []).filter((group) => !blocked(group.id));
    for (const group of data.groups) {
      group.categories = (group.categories || []).filter((category) => !blocked(category.id));
      for (const category of group.categories)
        category.items = (category.items || []).filter((item) => !blocked(item.id));
    }
    for (const [label, id] of Object.entries(data.valueItemIds || {}))
      if (itemBlocked(id)) {
        delete data.values?.[label];
        delete data.valueItemIds[label];
        delete data.staticValueMeta?.[label];
      }
    for (const month of Object.values(data.months || {})) {
      for (const tx of month.transactions || [])
        if (itemBlocked(tx.tagItemId) && !getRecordValue(barriers, tx.tagItemId).causeIds?.length) {
          const barrier = getRecordValue(barriers, tx.tagItemId);
          barrier.transactionIds = [...new Set([...(barrier.transactionIds || []), tx.id])].sort(
            compareIds
          );
          transactions.add(tx.id);
        }
      month.transactions = (month.transactions || []).filter(
        (tx) => !itemBlocked(tx.tagItemId) && !transactions.has(tx.id)
      );
      for (const [label, id] of Object.entries(month.manualEntryItemIds || {}))
        if (itemBlocked(id)) {
          delete month.manualEntries?.[label];
          delete month.manualEntryItemIds[label];
          delete month.manualEntryMeta?.[label];
        }
    }
    if (Array.isArray(config.tagHealthWarnings)) {
      const aliases = new Set(
        Object.values(barriers)
          .filter((entry) => entry.kind === "item" && typeof entry.alias === "string")
          .map((entry) => entry.alias)
      );
      for (const row of data.deletionRelations?.rows || [])
        if (itemBlocked(row.id) && typeof row.alias === "string") aliases.add(row.alias);
      config.tagHealthWarnings = config.tagHealthWarnings.filter(
        (warning) =>
          String(warning.year) !== year ||
          (!aliases.has(warning.targetItem) && !aliases.has(warning.legacyTag))
      );
    }
  }
  return config;
}
