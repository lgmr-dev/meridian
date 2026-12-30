import {
  createSafeRecord,
  ensureRecordValue,
  getRecordValue,
  hasRecordValue,
  setRecordValue,
} from "../../utils/safeRecord";
import {
  assertEntityIdentityMetadata,
  collectionIdentityPath,
  entityChildSegments,
  entityIdentityPath,
  legacyCollectionIdentityPath,
  legacyEntityIdentityPath,
  migrateEntityIdentityMetadata,
} from "./entityIdentity";
import {
  LOGICAL_TICKS_PER_MILLISECOND,
  NETWORTH_LOGICAL_TIMESTAMP_PREFIX,
  clone,
  isPlainObject,
  jsonEqual,
  pruneTombstones,
  shouldTakeIncomingDeliveryMeta,
  takeIncomingTimestamp,
  timestampValue,
} from "../../utils/persistedMerge";

const LEGACY_ENTITY_BASELINE = "1970-01-01T00:00:00.001Z";
let netWorthLogicalClockTicks = 0n;

function observeTimestampTree(value) {
  if (typeof value === "string") {
    const observed = timestampValue(value);
    if (observed > netWorthLogicalClockTicks) netWorthLogicalClockTicks = observed;
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const child of Object.values(value)) observeTimestampTree(child);
}

export function nextNetWorthMergeTimestamp(...observedValues) {
  for (const value of observedValues) {
    if (!value || typeof value !== "object") continue;
    observeTimestampTree(value._mergeMeta);
    observeTimestampTree(value.snapshotTombstones);
    for (const snapshot of value.snapshots || []) {
      const observed = timestampValue(snapshot?.last_modified_at);
      if (observed > netWorthLogicalClockTicks) netWorthLogicalClockTicks = observed;
    }
  }
  const wallClockTicks = BigInt(Date.now()) * LOGICAL_TICKS_PER_MILLISECOND;
  netWorthLogicalClockTicks =
    wallClockTicks > netWorthLogicalClockTicks ? wallClockTicks : netWorthLogicalClockTicks + 1n;
  return `${NETWORTH_LOGICAL_TIMESTAMP_PREFIX}${netWorthLogicalClockTicks}`;
}

function latestTimestamp(a, b) {
  return timestampValue(a) >= timestampValue(b) ? a : b;
}

function retainPresentAgainstAbsence(
  presentTimestamp,
  absenceTimestamp,
  absenceWinsTie,
  absenceHasExplicitTimestamp
) {
  if (!absenceHasExplicitTimestamp) return true;
  if (presentTimestamp > absenceTimestamp) return true;
  if (presentTimestamp < absenceTimestamp) return false;
  return !absenceWinsTie;
}

function mergeTimestampMap(current = {}, incoming = {}) {
  const result = createSafeRecord();
  for (const key of new Set([...Object.keys(current || {}), ...Object.keys(incoming || {})])) {
    setRecordValue(
      result,
      key,
      latestTimestamp(getRecordValue(current, key), getRecordValue(incoming, key))
    );
  }
  return result;
}

function mergeNestedTimestampMap(current = {}, incoming = {}) {
  const result = createSafeRecord();
  for (const key of new Set([...Object.keys(current || {}), ...Object.keys(incoming || {})])) {
    setRecordValue(
      result,
      key,
      mergeTimestampMap(getRecordValue(current, key, {}), getRecordValue(incoming, key, {}))
    );
  }
  return result;
}

function mergeTripleTimestampMap(current = {}, incoming = {}) {
  const result = createSafeRecord();
  for (const key of new Set([...Object.keys(current || {}), ...Object.keys(incoming || {})])) {
    setRecordValue(
      result,
      key,
      mergeNestedTimestampMap(getRecordValue(current, key, {}), getRecordValue(incoming, key, {}))
    );
  }
  return result;
}

function byId(items = []) {
  const result = new Map();
  for (const item of items || []) {
    if (item?.id) result.set(item.id, item);
  }
  return result;
}

function mergeEntityMetadata(currentMeta = {}, incomingMeta = {}) {
  return {
    entityFields: mergeNestedTimestampMap(
      currentMeta.entityFields || {},
      incomingMeta.entityFields || {}
    ),
    entityTombstones: mergeTimestampMap(
      currentMeta.entityTombstones || {},
      incomingMeta.entityTombstones || {}
    ),
    collectionOrders: mergeTimestampMap(
      currentMeta.collectionOrders || {},
      incomingMeta.collectionOrders || {}
    ),
  };
}

function holdingLocationRecord(record, implicit = false) {
  if (!isPlainObject(record)) return null;
  if (record.assetClassId !== null && typeof record.assetClassId !== "string") return null;
  if (!timestampValue(record.timestamp)) return null;
  const effectiveImplicit = implicit || record.timestamp === LEGACY_ENTITY_BASELINE;
  return {
    assetClassId: record.assetClassId,
    timestamp: record.timestamp,
    ...(effectiveImplicit ? { _implicit: true } : {}),
  };
}

function compareUnicodeCodePoints(left, right) {
  const leftPoints = Array.from(left, (value) => value.codePointAt(0));
  const rightPoints = Array.from(right, (value) => value.codePointAt(0));
  for (let index = 0; index < Math.min(leftPoints.length, rightPoints.length); index += 1) {
    if (leftPoints[index] !== rightPoints[index]) return leftPoints[index] - rightPoints[index];
  }
  return leftPoints.length - rightPoints.length;
}

function chooseHoldingLocation(current, incoming) {
  const left = holdingLocationRecord(current, current?._implicit === true);
  const right = holdingLocationRecord(incoming, incoming?._implicit === true);
  if (!left) return right;
  if (!right) return left;
  const leftTs = left._implicit ? 0n : timestampValue(left.timestamp);
  const rightTs = right._implicit ? 0n : timestampValue(right.timestamp);
  if (leftTs !== rightTs) return leftTs > rightTs ? left : right;
  if (left.assetClassId === right.assetClassId) return left._implicit ? right : left;
  if (left._implicit && right._implicit) {
    throw new TypeError("Net Worth legacy holding location is ambiguous");
  }
  if (left._implicit !== right._implicit) return left._implicit ? right : left;
  if (left.assetClassId === null || right.assetClassId === null) {
    return left.assetClassId === null ? left : right;
  }
  return compareUnicodeCodePoints(left.assetClassId, right.assetClassId) <= 0 ? left : right;
}

function mergeHoldingLocations(current = {}, incoming = {}) {
  const result = createSafeRecord();
  for (const snapshotId of new Set([
    ...Object.keys(current || {}),
    ...Object.keys(incoming || {}),
  ])) {
    const currentAccounts = getRecordValue(current, snapshotId, {});
    const incomingAccounts = getRecordValue(incoming, snapshotId, {});
    for (const accountId of new Set([
      ...Object.keys(currentAccounts || {}),
      ...Object.keys(incomingAccounts || {}),
    ])) {
      const currentHoldings = getRecordValue(currentAccounts, accountId, {});
      const incomingHoldings = getRecordValue(incomingAccounts, accountId, {});
      for (const holdingId of new Set([
        ...Object.keys(currentHoldings || {}),
        ...Object.keys(incomingHoldings || {}),
      ])) {
        const selected = chooseHoldingLocation(
          getRecordValue(currentHoldings, holdingId),
          getRecordValue(incomingHoldings, holdingId)
        );
        if (!selected) continue;
        setRecordValue(
          ensureRecordValue(ensureRecordValue(result, snapshotId), accountId),
          holdingId,
          { assetClassId: selected.assetClassId, timestamp: selected.timestamp }
        );
      }
    }
  }
  return result;
}

function flatLiveHoldingClasses(config) {
  const result = new Map();
  for (const snapshot of config?.snapshots || []) {
    if (!snapshot?.id) continue;
    for (const account of snapshot.accounts || []) {
      if (!account?.id) continue;
      const seen = new Set();
      for (const assetClass of account.assetClasses || []) {
        if (!assetClass?.id) continue;
        for (const holding of assetClass.holdings || []) {
          if (!holding?.id) continue;
          if (seen.has(holding.id)) {
            throw new TypeError("Net Worth account contains duplicate holding IDs");
          }
          seen.add(holding.id);
          result.set(JSON.stringify([snapshot.id, account.id, holding.id]), {
            snapshotId: String(snapshot.id),
            accountId: String(account.id),
            holdingId: String(holding.id),
            assetClassId: String(assetClass.id),
            snapshot,
            account,
            assetClass,
            holding,
          });
        }
      }
    }
  }
  return result;
}

function holdingSegments(identity, assetClassId) {
  return entityChildSegments(
    entityChildSegments(
      entityChildSegments([["snapshot", identity.snapshotId]], "account", identity.accountId),
      "assetClass",
      assetClassId
    ),
    "holding",
    identity.holdingId
  );
}

function rawEntityFieldTimestamp(meta, segments, field, fallback = LEGACY_ENTITY_BASELINE) {
  const canonical = getRecordValue(
    getRecordValue(meta?.entityFields, entityIdentityPath(segments), {}),
    field
  );
  const legacy = getRecordValue(
    getRecordValue(meta?.entityFields, legacyEntityIdentityPath(segments), {}),
    field
  );
  const selected = latestTimestamp(canonical, legacy);
  return timestampValue(selected) ? selected : fallback;
}

function carryMovedHoldingFieldTimestamps(meta, before, after, now) {
  if (!before || !after || before.assetClassId === after.assetClassId) return;
  const previousSegments = holdingSegments(before, before.assetClassId);
  const nextSegments = holdingSegments(after, after.assetClassId);
  const nextFields = ensureRecordValue(meta.entityFields, entityIdentityPath(nextSegments));
  for (const field of new Set([
    ...Object.keys(before.holding || {}),
    ...Object.keys(after.holding || {}),
  ])) {
    if (field === "id") continue;
    setRecordValue(
      nextFields,
      field,
      jsonEqual(before.holding?.[field], after.holding?.[field])
        ? rawEntityFieldTimestamp(meta, previousSegments, field)
        : now
    );
  }
}

function holdingFieldTimestamp(meta, candidate, field) {
  const snapshotFallback =
    timestampValue(
      getRecordValue(getRecordValue(meta?.snapshotFields, candidate.snapshotId, {}), "accounts")
    ) || snapshotTs(getRecordValue(meta?.snapshots, candidate.snapshotId), candidate.snapshot);
  const accountPath = entityChildSegments(
    [["snapshot", candidate.snapshotId]],
    "account",
    candidate.accountId
  );
  const accountFallback = entityFieldTimestamp(meta, accountPath, "assetClasses", snapshotFallback);
  const assetClassPath = entityChildSegments(accountPath, "assetClass", candidate.assetClassId);
  const assetClassFallback = entityFieldTimestamp(
    meta,
    assetClassPath,
    "holdings",
    accountFallback
  );
  return entityFieldTimestamp(
    meta,
    entityChildSegments(assetClassPath, "holding", candidate.holdingId),
    field,
    assetClassFallback
  );
}

function holdingFieldOverlaysForMerge(current, incoming, currentMeta, incomingMeta, locations) {
  const currentHoldings = flatLiveHoldingClasses(current);
  const incomingHoldings = flatLiveHoldingClasses(incoming);
  const result = new Map();
  for (const key of new Set([...currentHoldings.keys(), ...incomingHoldings.keys()])) {
    const candidates = [
      currentHoldings.has(key) ? { ...currentHoldings.get(key), meta: currentMeta } : null,
      incomingHoldings.has(key) ? { ...incomingHoldings.get(key), meta: incomingMeta } : null,
    ].filter(Boolean);
    const identity = candidates[0];
    const selectedClassId = getHoldingLocation(locations, identity)?.assetClassId;
    if (typeof selectedClassId !== "string") continue;
    const selected = candidates.filter((candidate) => candidate.assetClassId === selectedClassId);
    const displaced = candidates.filter((candidate) => candidate.assetClassId !== selectedClassId);
    if (selected.length === 0 || displaced.length === 0) continue;

    const changes = createSafeRecord();
    const fields = new Set(candidates.flatMap((candidate) => Object.keys(candidate.holding || {})));
    fields.delete("id");
    for (const field of fields) {
      let selectedTimestamp = 0n;
      for (const candidate of selected) {
        const observed = holdingFieldTimestamp(candidate.meta, candidate, field);
        if (observed > selectedTimestamp) selectedTimestamp = observed;
      }
      let winner = null;
      for (const candidate of displaced) {
        const observed = holdingFieldTimestamp(candidate.meta, candidate, field);
        if (observed > selectedTimestamp && (!winner || observed > winner.timestamp)) {
          winner = { candidate, timestamp: observed };
        }
      }
      if (!winner) continue;
      const present = Object.prototype.hasOwnProperty.call(winner.candidate.holding, field);
      setRecordValue(changes, field, {
        present,
        ...(present ? { value: clone(winner.candidate.holding[field]) } : {}),
      });
    }
    if (Object.keys(changes).length > 0) result.set(key, changes);
  }
  return result;
}

function setHoldingLocation(locations, identity, location) {
  setRecordValue(
    ensureRecordValue(ensureRecordValue(locations, identity.snapshotId), identity.accountId),
    identity.holdingId,
    location
  );
}

function getHoldingLocation(locations, identity) {
  return getRecordValue(
    getRecordValue(getRecordValue(locations, identity.snapshotId, {}), identity.accountId, {}),
    identity.holdingId
  );
}

function effectiveHoldingLocations(config) {
  const result = mergeHoldingLocations({}, config?._mergeMeta?.holdingLocations || {});
  for (const identity of flatLiveHoldingClasses(config).values()) {
    const existing = getHoldingLocation(result, identity);
    if (existing && existing.assetClassId !== identity.assetClassId) {
      throw new TypeError("Net Worth holding location metadata conflicts with live state");
    }
    if (!existing) {
      setHoldingLocation(result, identity, {
        assetClassId: identity.assetClassId,
        timestamp: LEGACY_ENTITY_BASELINE,
        _implicit: true,
      });
    }
  }
  return result;
}

function stampHoldingLocations(prev, next, meta, now) {
  const previous = flatLiveHoldingClasses(prev);
  const current = flatLiveHoldingClasses(next);
  const locations = mergeHoldingLocations({}, meta.holdingLocations || {});
  for (const key of new Set([...previous.keys(), ...current.keys()])) {
    const before = previous.get(key);
    const after = current.get(key);
    const identity = after || before;
    if (before?.assetClassId !== after?.assetClassId) {
      carryMovedHoldingFieldTimestamps(meta, before, after, now);
      setHoldingLocation(locations, identity, {
        assetClassId: after?.assetClassId ?? null,
        timestamp: now,
      });
    } else if (after && !getHoldingLocation(locations, identity)) {
      setHoldingLocation(locations, identity, {
        assetClassId: after.assetClassId,
        timestamp: LEGACY_ENTITY_BASELINE,
      });
    }
  }
  if (
    Object.keys(locations).length > 0 ||
    Object.prototype.hasOwnProperty.call(prev?._mergeMeta || {}, "holdingLocations") ||
    Object.prototype.hasOwnProperty.call(next?._mergeMeta || {}, "holdingLocations")
  ) {
    meta.holdingLocations = locations;
  } else {
    delete meta.holdingLocations;
  }
}

function applyHoldingLocations(snapshots, locations, fieldOverlays = new Map()) {
  for (const snapshot of snapshots || []) {
    for (const account of snapshot?.accounts || []) {
      for (const assetClass of account?.assetClasses || []) {
        const kept = [];
        for (const holding of assetClass.holdings || []) {
          if (!holding?.id) {
            kept.push(holding);
            continue;
          }
          const identity = {
            snapshotId: String(snapshot.id),
            accountId: String(account.id),
            holdingId: String(holding.id),
          };
          const location = getHoldingLocation(locations, {
            ...identity,
          });
          if (location && location.assetClassId !== assetClass.id) continue;
          const changes = fieldOverlays.get(
            JSON.stringify([identity.snapshotId, identity.accountId, identity.holdingId])
          );
          for (const [field, change] of Object.entries(changes || {})) {
            if (change.present) setRecordValue(holding, field, clone(change.value));
            else delete holding[field];
          }
          kept.push(holding);
        }
        assetClass.holdings = kept;
      }
    }
  }
  return snapshots;
}

function mergeNetWorthMetadataForStamp(currentMeta = {}, incomingMeta = {}) {
  const entityMetadata = mergeEntityMetadata(currentMeta, incomingMeta);
  const holdingLocations = mergeHoldingLocations(
    currentMeta.holdingLocations,
    incomingMeta.holdingLocations
  );
  const result = {
    topLevel: mergeTimestampMap(currentMeta.topLevel, incomingMeta.topLevel),
    snapshots: mergeTimestampMap(currentMeta.snapshots, incomingMeta.snapshots),
    snapshotFields: mergeNestedTimestampMap(
      currentMeta.snapshotFields,
      incomingMeta.snapshotFields
    ),
    snapshotMapFields: mergeTripleTimestampMap(
      currentMeta.snapshotMapFields,
      incomingMeta.snapshotMapFields
    ),
    groupTagWeights: mergeNestedTimestampMap(
      currentMeta.groupTagWeights,
      incomingMeta.groupTagWeights
    ),
    ...entityMetadata,
  };
  if (
    Object.keys(holdingLocations).length > 0 ||
    Object.prototype.hasOwnProperty.call(currentMeta, "holdingLocations") ||
    Object.prototype.hasOwnProperty.call(incomingMeta, "holdingLocations")
  ) {
    result.holdingLocations = holdingLocations;
  }
  return result;
}

function stampEntityArray(prevItems, nextItems, meta, parentSegments, kind, now) {
  const previous = byId(prevItems);
  const next = byId(nextItems);
  const orderKey = collectionIdentityPath(parentSegments, kind);
  const prevOrder = (prevItems || []).map((item) => item?.id).filter(Boolean);
  const nextOrder = (nextItems || []).map((item) => item?.id).filter(Boolean);
  if (!jsonEqual(prevOrder, nextOrder)) setRecordValue(meta.collectionOrders, orderKey, now);

  for (const id of previous.keys()) {
    if (!next.has(id)) {
      const segments = entityChildSegments(parentSegments, kind, id);
      setRecordValue(meta.entityTombstones, entityIdentityPath(segments), now);
    }
  }

  for (const [id, item] of next.entries()) {
    const segments = entityChildSegments(parentSegments, kind, id);
    const path = entityIdentityPath(segments);
    const previousItem = previous.get(id);
    const fieldTimestamps = ensureRecordValue(meta.entityFields, path);
    for (const field of new Set([...Object.keys(previousItem || {}), ...Object.keys(item || {})])) {
      if (field === "id" || field === "assetClasses" || field === "holdings") continue;
      if (!jsonEqual(getRecordValue(previousItem, field), getRecordValue(item, field))) {
        setRecordValue(fieldTimestamps, field, now);
      } else if (!getRecordValue(fieldTimestamps, field)) {
        setRecordValue(fieldTimestamps, field, LEGACY_ENTITY_BASELINE);
      }
    }
    if (kind === "account") {
      stampEntityArray(
        previousItem?.assetClasses,
        item?.assetClasses,
        meta,
        segments,
        "assetClass",
        now
      );
    } else if (kind === "assetClass") {
      stampEntityArray(previousItem?.holdings, item?.holdings, meta, segments, "holding", now);
    }
  }
}

function entityFieldTimestamp(meta, segments, field, fallback) {
  const canonical = timestampValue(
    getRecordValue(getRecordValue(meta?.entityFields, entityIdentityPath(segments), {}), field)
  );
  const legacy = timestampValue(
    getRecordValue(
      getRecordValue(meta?.entityFields, legacyEntityIdentityPath(segments), {}),
      field
    )
  );
  return (canonical >= legacy ? canonical : legacy) || fallback;
}

function entityFieldHasTimestamp(meta, segments, field) {
  const fields = meta?.entityFields;
  return (
    hasRecordValue(getRecordValue(fields, entityIdentityPath(segments), {}), field) ||
    hasRecordValue(getRecordValue(fields, legacyEntityIdentityPath(segments), {}), field)
  );
}

function mergeEntity(
  current,
  incoming,
  currentMeta,
  incomingMeta,
  segments,
  currentFallback,
  incomingFallback,
  incomingWinsTie,
  holdingLocations
) {
  if (!current) return clone(incoming);
  if (!incoming) return clone(current);
  const result = createSafeRecord();
  setRecordValue(result, "id", current.id || incoming.id);
  const fields = new Set([...Object.keys(current), ...Object.keys(incoming)]);
  for (const field of fields) {
    if (field === "id") continue;
    const currentHas = Object.prototype.hasOwnProperty.call(current, field);
    const incomingHas = Object.prototype.hasOwnProperty.call(incoming, field);
    const currentTs = entityFieldTimestamp(currentMeta, segments, field, currentFallback);
    const incomingTs = entityFieldTimestamp(incomingMeta, segments, field, incomingFallback);
    if (field === "assetClasses" && (currentHas || incomingHas)) {
      setRecordValue(
        result,
        field,
        mergeEntityArray(
          current[field],
          incoming[field],
          currentMeta,
          incomingMeta,
          segments,
          "assetClass",
          currentTs,
          incomingTs,
          incomingWinsTie,
          holdingLocations
        )
      );
    } else if (field === "holdings" && (currentHas || incomingHas)) {
      setRecordValue(
        result,
        field,
        mergeEntityArray(
          current[field],
          incoming[field],
          currentMeta,
          incomingMeta,
          segments,
          "holding",
          currentTs,
          incomingTs,
          incomingWinsTie,
          holdingLocations
        )
      );
    } else if (currentHas && incomingHas) {
      setRecordValue(
        result,
        field,
        clone(
          takeIncomingTimestamp(currentTs, incomingTs, incomingWinsTie)
            ? incoming[field]
            : current[field]
        )
      );
    } else if (
      currentHas &&
      retainPresentAgainstAbsence(
        currentTs,
        incomingTs,
        incomingWinsTie,
        entityFieldHasTimestamp(incomingMeta, segments, field)
      )
    ) {
      setRecordValue(result, field, clone(current[field]));
    } else if (
      incomingHas &&
      retainPresentAgainstAbsence(
        incomingTs,
        currentTs,
        !incomingWinsTie,
        entityFieldHasTimestamp(currentMeta, segments, field)
      )
    ) {
      setRecordValue(result, field, clone(incoming[field]));
    }
  }
  return result;
}

function mergeEntityArray(
  currentItems = [],
  incomingItems = [],
  currentMeta,
  incomingMeta,
  parentSegments,
  kind,
  currentFallback = 0,
  incomingFallback = 0,
  incomingWinsTie = true,
  holdingLocations
) {
  const currentRows = Array.isArray(currentItems) ? currentItems : [];
  const incomingRows = Array.isArray(incomingItems) ? incomingItems : [];
  if ([...currentRows, ...incomingRows].some((item) => !item?.id)) {
    return clone(
      takeIncomingTimestamp(currentFallback, incomingFallback, incomingWinsTie)
        ? incomingRows
        : currentRows
    );
  }
  const current = byId(currentRows);
  const incoming = byId(incomingRows);
  const tombstones = mergeTimestampMap(
    currentMeta?.entityTombstones,
    incomingMeta?.entityTombstones
  );
  const rows = new Map();
  for (const id of new Set([...current.keys(), ...incoming.keys()])) {
    const segments = entityChildSegments(parentSegments, kind, id);
    const path = entityIdentityPath(segments);
    const legacyPath = legacyEntityIdentityPath(segments);
    const tombstone = latestTimestamp(
      getRecordValue(tombstones, path),
      getRecordValue(tombstones, legacyPath)
    );
    let locationOverridesTombstone = false;
    if (kind === "holding" && tombstone) {
      const snapshotId = parentSegments.find(([segmentKind]) => segmentKind === "snapshot")?.[1];
      const accountId = parentSegments.find(([segmentKind]) => segmentKind === "account")?.[1];
      const assetClassId = parentSegments.find(
        ([segmentKind]) => segmentKind === "assetClass"
      )?.[1];
      const location = getHoldingLocation(holdingLocations, {
        snapshotId,
        accountId,
        holdingId: String(id),
      });
      locationOverridesTombstone =
        location?.assetClassId === assetClassId &&
        location.timestamp !== LEGACY_ENTITY_BASELINE &&
        timestampValue(location.timestamp) > timestampValue(tombstone);
    }
    if (tombstone && !locationOverridesTombstone) continue;
    rows.set(
      id,
      mergeEntity(
        current.get(id),
        incoming.get(id),
        currentMeta,
        incomingMeta,
        segments,
        currentFallback,
        incomingFallback,
        incomingWinsTie,
        holdingLocations
      )
    );
  }
  const orderKey = collectionIdentityPath(parentSegments, kind);
  const legacyOrderKey = legacyCollectionIdentityPath(parentSegments, kind);
  const orderTimestamp = (meta) => {
    const canonical = timestampValue(meta?.collectionOrders?.[orderKey]);
    const legacy = timestampValue(meta?.collectionOrders?.[legacyOrderKey]);
    return canonical >= legacy ? canonical : legacy;
  };
  const currentOrderTs = orderTimestamp(currentMeta) || currentFallback;
  const incomingOrderTs = orderTimestamp(incomingMeta) || incomingFallback;
  const preferIncoming = takeIncomingTimestamp(currentOrderTs, incomingOrderTs, incomingWinsTie);
  const preferred = preferIncoming ? incomingRows : currentRows;
  const secondary = preferIncoming ? currentRows : incomingRows;
  const orderedIds = [];
  for (const item of [...preferred, ...secondary]) {
    if (item?.id && rows.has(item.id) && !orderedIds.includes(item.id)) orderedIds.push(item.id);
  }
  return orderedIds.map((id) => rows.get(id));
}

function groupTagWeightKeys(a = {}, b = {}) {
  const groups = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  const keys = [];
  for (const group of groups) {
    const tags = new Set([
      ...Object.keys(getRecordValue(a, group, {})),
      ...Object.keys(getRecordValue(b, group, {})),
    ]);
    for (const tag of tags) keys.push([group, tag]);
  }
  return keys;
}

const SNAPSHOT_ENTRY_MAP_FIELDS = new Set([
  "groupTags",
  "categoryTags",
  "categoryAssetClasses",
  "groupTagWeights",
  "fxRates",
]);

function snapshotMapEntries(field, value = {}) {
  if (!isPlainObject(value)) return new Map();
  if (field !== "groupTagWeights") return new Map(Object.entries(value));
  const entries = new Map();
  for (const [group, tags] of Object.entries(value || {})) {
    for (const [tag, weight] of Object.entries(tags || {})) {
      entries.set(JSON.stringify([group, tag]), weight);
    }
  }
  return entries;
}

function snapshotMapFromEntries(field, entries) {
  if (field !== "groupTagWeights") return Object.fromEntries(entries);
  const result = createSafeRecord();
  for (const [encodedKey, weight] of entries) {
    const [group, tag] = JSON.parse(encodedKey);
    setRecordValue(ensureRecordValue(result, group), tag, weight);
  }
  return result;
}

function stampSnapshotEntryMap(prevSnap, snap, meta, snapshotId, field, now) {
  const previous = snapshotMapEntries(field, prevSnap?.[field]);
  const next = snapshotMapEntries(field, snap?.[field]);
  for (const key of new Set([...previous.keys(), ...next.keys()])) {
    if (!jsonEqual(previous.get(key), next.get(key))) {
      const snapshotFields = ensureRecordValue(meta.snapshotMapFields, snapshotId);
      setRecordValue(ensureRecordValue(snapshotFields, field), key, now);
    }
  }
}

function mergeSnapshotEntryMap(
  field,
  currentValue,
  incomingValue,
  currentMeta,
  incomingMeta,
  snapshotId,
  currentFallback,
  incomingFallback,
  incomingWinsTie = true
) {
  const current = snapshotMapEntries(field, currentValue);
  const incoming = snapshotMapEntries(field, incomingValue);
  const result = new Map();
  for (const key of new Set([...current.keys(), ...incoming.keys()])) {
    const currentHas = current.has(key);
    const incomingHas = incoming.has(key);
    const currentEntryTs = timestampValue(
      getRecordValue(
        getRecordValue(getRecordValue(currentMeta?.snapshotMapFields, snapshotId, {}), field, {}),
        key
      )
    );
    const incomingEntryTs = timestampValue(
      getRecordValue(
        getRecordValue(getRecordValue(incomingMeta?.snapshotMapFields, snapshotId, {}), field, {}),
        key
      )
    );
    const currentTs = currentEntryTs || (currentHas ? currentFallback : 0);
    const incomingTs = incomingEntryTs || (incomingHas ? incomingFallback : 0);
    if (currentHas && incomingHas) {
      result.set(
        key,
        clone(
          takeIncomingTimestamp(currentTs, incomingTs, incomingWinsTie)
            ? incoming.get(key)
            : current.get(key)
        )
      );
    } else if (
      currentHas &&
      retainPresentAgainstAbsence(
        currentTs,
        incomingTs,
        incomingWinsTie,
        hasRecordValue(
          getRecordValue(
            getRecordValue(incomingMeta?.snapshotMapFields, snapshotId, {}),
            field,
            {}
          ),
          key
        )
      )
    ) {
      result.set(key, clone(current.get(key)));
    } else if (
      incomingHas &&
      retainPresentAgainstAbsence(
        incomingTs,
        currentTs,
        !incomingWinsTie,
        hasRecordValue(
          getRecordValue(getRecordValue(currentMeta?.snapshotMapFields, snapshotId, {}), field, {}),
          key
        )
      )
    ) {
      result.set(key, clone(incoming.get(key)));
    }
  }
  return snapshotMapFromEntries(field, result);
}

export function stampNetWorth(prevValue, nextValue) {
  if (!isPlainObject(nextValue)) return nextValue;

  const prev = clone(isPlainObject(prevValue) ? prevValue : {});
  const next = clone(nextValue);
  migrateEntityIdentityMetadata(prev);
  migrateEntityIdentityMetadata(next);
  const now = nextNetWorthMergeTimestamp(prev, next);
  const meta = mergeNetWorthMetadataForStamp(prev._mergeMeta, next._mergeMeta);
  meta.topLevel = meta.topLevel || {};
  meta.snapshots = meta.snapshots || {};
  meta.snapshotFields = meta.snapshotFields || {};
  meta.snapshotMapFields = meta.snapshotMapFields || {};
  meta.groupTagWeights = meta.groupTagWeights || {};
  meta.entityFields = meta.entityFields || {};
  meta.entityTombstones = meta.entityTombstones || {};
  meta.collectionOrders = meta.collectionOrders || {};

  const topLevelKeys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const field of topLevelKeys) {
    if (
      field === "snapshots" ||
      field === "snapshotTombstones" ||
      field === "groupTagWeights" ||
      field === "_mergeMeta" ||
      field === "_meta"
    ) {
      continue;
    }
    if (!jsonEqual(getRecordValue(prev, field), getRecordValue(next, field))) {
      setRecordValue(meta.topLevel, field, now);
    }
  }

  for (const [group, tag] of groupTagWeightKeys(prev.groupTagWeights, next.groupTagWeights)) {
    const previousGroup = getRecordValue(prev.groupTagWeights, group, {});
    const nextGroup = getRecordValue(next.groupTagWeights, group, {});
    if (!jsonEqual(getRecordValue(previousGroup, tag), getRecordValue(nextGroup, tag))) {
      setRecordValue(ensureRecordValue(meta.groupTagWeights, group), tag, now);
    }
  }

  const prevSnaps = byId(prev.snapshots);
  let nextSnaps = byId(next.snapshots);
  next.snapshotTombstones = pruneTombstones({
    ...(prev.snapshotTombstones || {}),
    ...(next.snapshotTombstones || {}),
  });
  for (const id of prevSnaps.keys()) {
    if (!nextSnaps.has(id)) setRecordValue(next.snapshotTombstones, id, now);
  }
  next.snapshots = (next.snapshots || []).filter(
    (snap) => !snap?.id || !getRecordValue(next.snapshotTombstones, snap.id)
  );
  nextSnaps = byId(next.snapshots);

  for (const [id, snap] of nextSnaps.entries()) {
    const prevSnap = prevSnaps.get(id);
    const snapshotSegments = [["snapshot", String(id)]];
    stampEntityArray(prevSnap?.accounts, snap.accounts, meta, snapshotSegments, "account", now);
    stampEntityArray(prevSnap?.cashflows, snap.cashflows, meta, snapshotSegments, "cashflow", now);
    for (const field of SNAPSHOT_ENTRY_MAP_FIELDS) {
      stampSnapshotEntryMap(prevSnap, snap, meta, id, field, now);
    }
    if (!prevSnap) {
      setRecordValue(meta.snapshots, id, now);
      const snapshotFields = ensureRecordValue(meta.snapshotFields, id);
      for (const field of Object.keys(snap)) {
        if (field !== "last_modified_at") setRecordValue(snapshotFields, field, now);
      }
      snap.last_modified_at = now;
      continue;
    }

    const fields = new Set([...Object.keys(prevSnap), ...Object.keys(snap)]);
    let changed = false;
    const snapshotFields = ensureRecordValue(meta.snapshotFields, id);
    for (const field of fields) {
      if (field === "last_modified_at") continue;
      if (!jsonEqual(getRecordValue(prevSnap, field), getRecordValue(snap, field))) {
        setRecordValue(snapshotFields, field, now);
        changed = true;
      }
    }
    if (changed) {
      setRecordValue(meta.snapshots, id, now);
      snap.last_modified_at = now;
    }
  }

  stampHoldingLocations(prev, next, meta, now);
  next._mergeMeta = meta;
  return next;
}

function mergeTopLevel(
  current,
  incoming,
  currentMeta,
  incomingMeta,
  skip = [],
  incomingWinsTie = true
) {
  const merged = { ...current };
  const skipped = new Set(skip);
  for (const field of Object.keys(incoming || {})) {
    if (skipped.has(field)) continue;
    const currentTs = timestampValue(getRecordValue(currentMeta?.topLevel, field));
    const incomingTs = timestampValue(getRecordValue(incomingMeta?.topLevel, field));
    if (
      !hasRecordValue(current, field) ||
      takeIncomingTimestamp(currentTs, incomingTs, incomingWinsTie)
    ) {
      setRecordValue(merged, field, clone(incoming[field]));
    }
  }
  return merged;
}

function mergeGroupTagWeights(
  current = {},
  incoming = {},
  currentMeta = {},
  incomingMeta = {},
  incomingWinsTie = true
) {
  const result = createSafeRecord();
  for (const [group, tag] of groupTagWeightKeys(current, incoming)) {
    const currentGroup = getRecordValue(current, group, {});
    const incomingGroup = getRecordValue(incoming, group, {});
    const currentGroupMeta = getRecordValue(currentMeta?.groupTagWeights, group, {});
    const incomingGroupMeta = getRecordValue(incomingMeta?.groupTagWeights, group, {});
    const currentHas = Object.prototype.hasOwnProperty.call(currentGroup, tag);
    const incomingHas = Object.prototype.hasOwnProperty.call(incomingGroup, tag);
    const currentTs = timestampValue(getRecordValue(currentGroupMeta, tag));
    const incomingTs = timestampValue(getRecordValue(incomingGroupMeta, tag));
    let pick = null;
    if (currentHas && incomingHas) {
      pick = takeIncomingTimestamp(currentTs, incomingTs, incomingWinsTie) ? "incoming" : "current";
    } else if (currentHas && !incomingHas) {
      pick = retainPresentAgainstAbsence(
        currentTs,
        incomingTs,
        incomingWinsTie,
        hasRecordValue(incomingGroupMeta, tag)
      )
        ? "current"
        : null;
    } else if (!currentHas && incomingHas) {
      pick = retainPresentAgainstAbsence(
        incomingTs,
        currentTs,
        !incomingWinsTie,
        hasRecordValue(currentGroupMeta, tag)
      )
        ? "incoming"
        : null;
    }
    if (pick) {
      setRecordValue(
        ensureRecordValue(result, group),
        tag,
        pick === "incoming" ? getRecordValue(incomingGroup, tag) : getRecordValue(currentGroup, tag)
      );
    }
  }
  return result;
}

function snapshotTs(meta, snap) {
  const metaTs = timestampValue(meta);
  const snapshotTimestamp = timestampValue(snap?.last_modified_at);
  return metaTs >= snapshotTimestamp ? metaTs : snapshotTimestamp;
}

function tombstoneComparableSnapshotTs(meta, snap, tombstoneTs) {
  if (!tombstoneTs) return snapshotTs(meta, snap);
  return 0;
}

function mergeSnapshot(
  currentSnap,
  incomingSnap,
  currentMeta,
  incomingMeta,
  holdingLocations,
  incomingWinsTie = true
) {
  if (!currentSnap) return clone(incomingSnap);
  if (!incomingSnap) return clone(currentSnap);

  const result = createSafeRecord();
  setRecordValue(result, "id", currentSnap.id || incomingSnap.id);
  const fields = new Set([...Object.keys(currentSnap), ...Object.keys(incomingSnap)]);
  for (const field of fields) {
    if (field === "id") continue;
    const currentHas = hasRecordValue(currentSnap, field);
    const incomingHas = hasRecordValue(incomingSnap, field);
    const currentFieldTs =
      timestampValue(
        getRecordValue(getRecordValue(currentMeta?.snapshotFields, currentSnap.id, {}), field)
      ) || snapshotTs(getRecordValue(currentMeta?.snapshots, currentSnap.id), currentSnap);
    const incomingFieldTs =
      timestampValue(
        getRecordValue(getRecordValue(incomingMeta?.snapshotFields, incomingSnap.id, {}), field)
      ) || snapshotTs(getRecordValue(incomingMeta?.snapshots, incomingSnap.id), incomingSnap);
    if (currentHas && incomingHas) {
      if (
        field === "accounts" &&
        (Array.isArray(currentSnap[field]) || Array.isArray(incomingSnap[field]))
      ) {
        setRecordValue(
          result,
          field,
          mergeEntityArray(
            currentSnap[field],
            incomingSnap[field],
            currentMeta,
            incomingMeta,
            [["snapshot", String(currentSnap.id || incomingSnap.id)]],
            "account",
            currentFieldTs,
            incomingFieldTs,
            incomingWinsTie,
            holdingLocations
          )
        );
      } else if (
        field === "cashflows" &&
        Array.isArray(currentSnap[field]) &&
        Array.isArray(incomingSnap[field])
      ) {
        setRecordValue(
          result,
          field,
          mergeEntityArray(
            currentSnap[field],
            incomingSnap[field],
            currentMeta,
            incomingMeta,
            [["snapshot", String(currentSnap.id || incomingSnap.id)]],
            "cashflow",
            currentFieldTs,
            incomingFieldTs,
            incomingWinsTie,
            holdingLocations
          )
        );
      } else if (
        SNAPSHOT_ENTRY_MAP_FIELDS.has(field) &&
        isPlainObject(currentSnap[field]) &&
        isPlainObject(incomingSnap[field])
      ) {
        setRecordValue(
          result,
          field,
          mergeSnapshotEntryMap(
            field,
            currentSnap[field],
            incomingSnap[field],
            currentMeta,
            incomingMeta,
            currentSnap.id || incomingSnap.id,
            currentFieldTs,
            incomingFieldTs,
            incomingWinsTie
          )
        );
      } else {
        setRecordValue(
          result,
          field,
          clone(
            takeIncomingTimestamp(currentFieldTs, incomingFieldTs, incomingWinsTie)
              ? incomingSnap[field]
              : currentSnap[field]
          )
        );
      }
    } else if (
      currentHas &&
      retainPresentAgainstAbsence(
        currentFieldTs,
        incomingFieldTs,
        incomingWinsTie,
        hasRecordValue(getRecordValue(incomingMeta?.snapshotFields, incomingSnap.id, {}), field)
      )
    ) {
      setRecordValue(result, field, clone(currentSnap[field]));
    } else if (
      incomingHas &&
      retainPresentAgainstAbsence(
        incomingFieldTs,
        currentFieldTs,
        !incomingWinsTie,
        hasRecordValue(getRecordValue(currentMeta?.snapshotFields, currentSnap.id, {}), field)
      )
    ) {
      setRecordValue(result, field, clone(incomingSnap[field]));
    }
  }
  const mergedTs = latestTimestamp(
    getRecordValue(currentMeta?.snapshots, currentSnap.id) || currentSnap.last_modified_at,
    getRecordValue(incomingMeta?.snapshots, incomingSnap.id) || incomingSnap.last_modified_at
  );
  if (mergedTs) setRecordValue(result, "last_modified_at", mergedTs);
  return result;
}

export function mergeNetWorth(
  currentValue,
  incomingValue,
  currentDeliveryMeta = null,
  incomingDeliveryMeta = null
) {
  const current = clone(isPlainObject(currentValue) ? currentValue : {});
  const incoming = clone(isPlainObject(incomingValue) ? incomingValue : {});
  assertEntityIdentityMetadata([current, incoming]);
  const currentMeta = current._mergeMeta || {};
  const incomingMeta = incoming._mergeMeta || {};
  const incomingWinsTie =
    currentDeliveryMeta || incomingDeliveryMeta
      ? shouldTakeIncomingDeliveryMeta(currentDeliveryMeta, incomingDeliveryMeta)
      : true;
  const holdingLocations = mergeHoldingLocations(
    effectiveHoldingLocations(current),
    effectiveHoldingLocations(incoming)
  );
  const holdingFieldOverlays = holdingFieldOverlaysForMerge(
    current,
    incoming,
    currentMeta,
    incomingMeta,
    holdingLocations
  );

  const tombstones = pruneTombstones({
    ...(current.snapshotTombstones || {}),
    ...(incoming.snapshotTombstones || {}),
  });
  for (const [id, ts] of Object.entries(current.snapshotTombstones || {})) {
    setRecordValue(tombstones, id, latestTimestamp(getRecordValue(tombstones, id), ts));
  }
  for (const [id, ts] of Object.entries(incoming.snapshotTombstones || {})) {
    setRecordValue(tombstones, id, latestTimestamp(getRecordValue(tombstones, id), ts));
  }

  const merged = mergeTopLevel(
    current,
    incoming,
    currentMeta,
    incomingMeta,
    ["snapshots", "snapshotTombstones", "groupTagWeights", "_mergeMeta"],
    incomingWinsTie
  );
  merged.groupTagWeights = mergeGroupTagWeights(
    current.groupTagWeights,
    incoming.groupTagWeights,
    currentMeta,
    incomingMeta,
    incomingWinsTie
  );
  if (
    typeof merged.baseCurrency === "string" &&
    Array.isArray(merged.displayCurrencies) &&
    !merged.displayCurrencies.includes(merged.baseCurrency)
  ) {
    merged.displayCurrencies = [...merged.displayCurrencies, merged.baseCurrency];
  }

  const currentSnaps = byId(current.snapshots);
  const incomingSnaps = byId(incoming.snapshots);
  const snapshotIds = new Set([...currentSnaps.keys(), ...incomingSnaps.keys()]);
  const snapshots = [];
  for (const id of snapshotIds) {
    const currentSnap = currentSnaps.get(id);
    const incomingSnap = incomingSnaps.get(id);
    const tombstoneTs = timestampValue(getRecordValue(tombstones, id));
    const currentTs = tombstoneComparableSnapshotTs(
      getRecordValue(currentMeta.snapshots, id),
      currentSnap,
      tombstoneTs
    );
    const incomingTs = tombstoneComparableSnapshotTs(
      getRecordValue(incomingMeta.snapshots, id),
      incomingSnap,
      tombstoneTs
    );
    if (tombstoneTs && tombstoneTs >= (currentTs >= incomingTs ? currentTs : incomingTs)) continue;
    snapshots.push(
      mergeSnapshot(
        currentSnap,
        incomingSnap,
        currentMeta,
        incomingMeta,
        holdingLocations,
        incomingWinsTie
      )
    );
  }
  const survivingIds = new Set(snapshots.filter((snap) => snap?.id).map((snap) => snap.id));
  const pruneMetaSnapshots = (currentMap, incomingMap) => {
    const mergedMap = mergeTimestampMap(currentMap, incomingMap);
    const result = createSafeRecord();
    for (const [id, ts] of Object.entries(mergedMap || {})) {
      if (survivingIds.has(id) || !getRecordValue(tombstones, id)) {
        setRecordValue(result, id, ts);
      }
    }
    return result;
  };
  const pruneMetaSnapshotFields = (currentMap, incomingMap) => {
    const mergedMap = mergeNestedTimestampMap(currentMap, incomingMap);
    const result = createSafeRecord();
    for (const [id, fields] of Object.entries(mergedMap || {})) {
      if (survivingIds.has(id) || !getRecordValue(tombstones, id)) {
        setRecordValue(result, id, fields);
      }
    }
    return result;
  };
  const pruneMetaSnapshotMapFields = (currentMap, incomingMap) => {
    const mergedMap = mergeTripleTimestampMap(currentMap, incomingMap);
    const result = createSafeRecord();
    for (const [id, fields] of Object.entries(mergedMap || {})) {
      if (survivingIds.has(id) || !getRecordValue(tombstones, id)) {
        setRecordValue(result, id, fields);
      }
    }
    return result;
  };
  merged.snapshots = applyHoldingLocations(snapshots, holdingLocations, holdingFieldOverlays);
  merged.snapshotTombstones = tombstones;
  const entityMetadata = mergeEntityMetadata(currentMeta, incomingMeta);
  const snapshotMapFields = pruneMetaSnapshotMapFields(
    currentMeta.snapshotMapFields,
    incomingMeta.snapshotMapFields
  );
  merged._mergeMeta = {
    topLevel: mergeTimestampMap(currentMeta.topLevel, incomingMeta.topLevel),
    snapshots: pruneMetaSnapshots(currentMeta.snapshots, incomingMeta.snapshots),
    snapshotFields: pruneMetaSnapshotFields(
      currentMeta.snapshotFields,
      incomingMeta.snapshotFields
    ),
    groupTagWeights: mergeNestedTimestampMap(
      currentMeta.groupTagWeights,
      incomingMeta.groupTagWeights
    ),
  };
  for (const field of ["entityFields", "entityTombstones", "collectionOrders"]) {
    if (
      Object.keys(entityMetadata[field]).length > 0 ||
      Object.prototype.hasOwnProperty.call(currentMeta, field) ||
      Object.prototype.hasOwnProperty.call(incomingMeta, field)
    ) {
      merged._mergeMeta[field] = entityMetadata[field];
    }
  }
  if (
    Object.keys(snapshotMapFields).length > 0 ||
    Object.prototype.hasOwnProperty.call(currentMeta, "snapshotMapFields") ||
    Object.prototype.hasOwnProperty.call(incomingMeta, "snapshotMapFields")
  ) {
    merged._mergeMeta.snapshotMapFields = snapshotMapFields;
  }
  if (
    Object.keys(holdingLocations).length > 0 ||
    Object.prototype.hasOwnProperty.call(currentMeta, "holdingLocations") ||
    Object.prototype.hasOwnProperty.call(incomingMeta, "holdingLocations")
  ) {
    merged._mergeMeta.holdingLocations = holdingLocations;
  }
  return merged;
}
