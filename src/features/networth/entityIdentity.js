const ENTITY_PATH_PREFIX = "entity-v2:";

function normalizeSegments(segments) {
  if (
    !Array.isArray(segments) ||
    segments.some(
      (segment) =>
        !Array.isArray(segment) ||
        segment.length !== 2 ||
        segment.some((part) => typeof part !== "string")
    )
  ) {
    throw new TypeError("Net Worth entity identity must be typed string segments");
  }
  return segments;
}

export function entityIdentityPath(segments) {
  return `${ENTITY_PATH_PREFIX}${JSON.stringify(normalizeSegments(segments))}`;
}

export function entityChildSegments(parentSegments, kind, id) {
  return [...normalizeSegments(parentSegments), [String(kind), String(id)]];
}

export function collectionIdentityPath(parentSegments, kind) {
  return entityIdentityPath(entityChildSegments(parentSegments, "collection", kind));
}

function pathKindsAreValid(segments, collection) {
  const kinds = segments.map(([kind]) => kind);
  const encodedKinds = JSON.stringify(kinds);
  const valid = collection
    ? [
        ["snapshot", "collection"],
        ["snapshot", "account", "collection"],
        ["snapshot", "account", "assetClass", "collection"],
      ]
    : [
        ["snapshot"],
        ["snapshot", "account"],
        ["snapshot", "cashflow"],
        ["snapshot", "account", "assetClass"],
        ["snapshot", "account", "assetClass", "holding"],
      ];
  if (!valid.some((candidate) => JSON.stringify(candidate) === encodedKinds)) return false;
  if (!collection) return true;
  const expectedCollectionKind = {
    2: new Set(["account", "cashflow"]),
    3: new Set(["assetClass"]),
    4: new Set(["holding"]),
  }[segments.length];
  return expectedCollectionKind?.has(segments.at(-1)[1]) || false;
}

function parseCanonicalEntityPath(key, collection = false) {
  if (typeof key !== "string" || !key.startsWith(ENTITY_PATH_PREFIX)) return null;
  try {
    const segments = normalizeSegments(JSON.parse(key.slice(ENTITY_PATH_PREFIX.length)));
    return pathKindsAreValid(segments, collection) ? segments : null;
  } catch {
    return null;
  }
}

export function legacyEntityIdentityPath(segments) {
  return normalizeSegments(segments)
    .map(([kind, id]) => `${kind}:${id}`)
    .join("/");
}

export function legacyCollectionIdentityPath(parentSegments, kind) {
  return `${legacyEntityIdentityPath(parentSegments)}/${kind}`;
}

function parseLegacyEntityPath(key, collection = false) {
  if (typeof key !== "string" || !key) return null;
  const parts = key.split("/");
  const collectionKind = collection ? parts.pop() : null;
  const segments = [];
  for (const part of parts) {
    const separator = part.indexOf(":");
    if (separator <= 0 || separator === part.length - 1) return null;
    segments.push([part.slice(0, separator), part.slice(separator + 1)]);
  }
  const kinds = segments.map(([kind]) => kind);
  const validEntityKinds = [
    ["snapshot"],
    ["snapshot", "account"],
    ["snapshot", "cashflow"],
    ["snapshot", "account", "assetClass"],
    ["snapshot", "account", "assetClass", "holding"],
  ];
  if (!validEntityKinds.some((candidate) => JSON.stringify(candidate) === JSON.stringify(kinds))) {
    return null;
  }
  if (collection) {
    const allowedCollection =
      (kinds.length === 1 && ["account", "cashflow"].includes(collectionKind)) ||
      (kinds.at(-1) === "account" && collectionKind === "assetClass") ||
      (kinds.at(-1) === "assetClass" && collectionKind === "holding");
    if (!allowedCollection) return null;
    return entityChildSegments(segments, "collection", collectionKind);
  }
  return segments;
}

export function parseEntityIdentityPath(key) {
  return parseCanonicalEntityPath(key, false) || parseLegacyEntityPath(key, false);
}

function addCandidate(map, legacyKey, canonicalKey) {
  let candidates = map.get(legacyKey);
  if (!candidates) {
    candidates = new Set();
    map.set(legacyKey, candidates);
  }
  candidates.add(canonicalKey);
}

function metadataCandidates(configs) {
  const entities = new Map();
  const collections = new Map();
  const visitCollection = (parentSegments, kind, rows) => {
    addCandidate(
      collections,
      legacyCollectionIdentityPath(parentSegments, kind),
      collectionIdentityPath(parentSegments, kind)
    );
    for (const row of rows || []) {
      if (!row?.id) continue;
      const segments = entityChildSegments(parentSegments, kind, row.id);
      addCandidate(entities, legacyEntityIdentityPath(segments), entityIdentityPath(segments));
      if (kind === "account") visitCollection(segments, "assetClass", row.assetClasses);
      if (kind === "assetClass") visitCollection(segments, "holding", row.holdings);
    }
  };
  for (const config of configs || []) {
    for (const snapshot of config?.snapshots || []) {
      if (!snapshot?.id) continue;
      const snapshotSegments = [["snapshot", String(snapshot.id)]];
      addCandidate(
        entities,
        legacyEntityIdentityPath(snapshotSegments),
        entityIdentityPath(snapshotSegments)
      );
      visitCollection(snapshotSegments, "account", snapshot.accounts);
      visitCollection(snapshotSegments, "cashflow", snapshot.cashflows);
    }
  }
  return { entities, collections };
}

export function assertEntityIdentityMetadata(configs) {
  const values = Array.isArray(configs) ? configs : [configs];
  const { entities, collections } = metadataCandidates(values);
  const check = (source, candidates, collection, destructive = false) => {
    for (const key of Object.keys(source || {})) {
      if (parseCanonicalEntityPath(key, collection)) continue;
      const candidateCount = candidates.get(key)?.size || 0;
      if (candidateCount > 1 || (destructive && candidateCount > 0)) {
        throw new TypeError("Net Worth entity metadata contains an ambiguous legacy identity");
      }
      if (!parseLegacyEntityPath(key, collection)) {
        throw new TypeError("Net Worth entity metadata contains an unparseable legacy identity");
      }
    }
  };
  for (const config of values) {
    const meta = config?._mergeMeta;
    if (!meta || typeof meta !== "object") continue;
    check(meta.entityFields, entities, false);
    check(meta.entityTombstones, entities, false, true);
    check(meta.collectionOrders, collections, true);
  }
}

export function migrateEntityIdentityMetadata(config) {
  assertEntityIdentityMetadata(config);
  return false;
}
