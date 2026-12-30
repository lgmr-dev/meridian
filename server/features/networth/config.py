import json
import math
import re as _re
import sys
from datetime import datetime

from server.platform import config_store

_NETWORTH_SCHEMA_VERSION = 1
_NETWORTH_MAX_SNAPSHOTS = 100_000
_NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT = 10_000
_NETWORTH_MAX_CASHFLOWS_PER_SNAPSHOT = 100_000
_NETWORTH_MAX_CLASSES_PER_ACCOUNT = 10_000
_NETWORTH_MAX_HOLDINGS_PER_ACCOUNT = 100_000


def _require_finite_json(value: object, path: str = "config") -> None:
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return
    if isinstance(value, int):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"{path} contains a non-finite number")
        return
    if isinstance(value, list):
        for index, item in enumerate(value):
            _require_finite_json(item, f"{path}[{index}]")
        return
    if isinstance(value, dict):
        for key, item in value.items():
            _require_finite_json(item, f"{path}.{key}")
        return
    raise ValueError(f"{path} contains an unsupported value")


def _require_optional_string(value: object, path: str) -> None:
    if value is not None and not isinstance(value, str):
        raise ValueError(f"{path} must be a string")


def _require_optional_number(value: object, path: str) -> None:
    if value is None:
        return
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{path} must be a finite number")
    if not math.isfinite(value):
        raise ValueError(f"{path} must be a finite number")


def _require_number(value: object, path: str) -> None:
    if value is None:
        raise ValueError(f"{path} must be a finite number")
    _require_optional_number(value, path)


def _require_currency_code(value: object, path: str) -> None:
    if value is None:
        return
    if not isinstance(value, str) or _re.fullmatch(r"[A-Z]{3}", value) is None:
        raise ValueError(f"{path} must be a normalized three-letter currency code")


def _require_currency_pair(value: object, path: str) -> None:
    if not isinstance(value, str) or _re.fullmatch(r"[A-Z]{3}/[A-Z]{3}", value) is None:
        raise ValueError(f"{path} must be a normalized currency pair")


def _require_enum(value: object, allowed: set[str], path: str) -> None:
    if not isinstance(value, str) or value not in allowed:
        raise ValueError(f"{path} is unsupported")


def _require_quote_provenance(pair: str, quote: dict, requested_day: str | None, path: str) -> None:
    _, target_currency = pair.split("/", 1)
    if "pair" in quote and quote["pair"] != pair:
        raise ValueError(f"{path}.pair must match its containing currency pair")
    if "targetCurrency" in quote and quote["targetCurrency"] != target_currency:
        raise ValueError(f"{path}.targetCurrency must match its containing currency pair")
    if "requestedDate" in quote and quote["requestedDate"] != requested_day:
        raise ValueError(f"{path}.requestedDate must match the financial event date")
    observed_day = quote.get("date")
    if observed_day is None:
        raise ValueError(f"{path}.date is required for a trusted FX quote")
    _require_iso_day(observed_day, f"{path}.date")
    if requested_day is None or observed_day > requested_day:
        raise ValueError(f"{path}.date must not be later than the requested date")


def _require_string_array(value: object, path: str) -> None:
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise ValueError(f"{path} must be a string array")


def _require_unique_tag_membership(value: object, path: str) -> None:
    _require_string_array(value, path)
    if len(set(value)) != len(value):
        raise ValueError(f"{path} must contain unique tag membership")


def _require_string_array_map(value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    for key, items in value.items():
        _require_string_array(items, f"{path}.{key}")


def _require_string_map(value: object, path: str) -> None:
    if not isinstance(value, dict) or any(not isinstance(item, str) for item in value.values()):
        raise ValueError(f"{path} must map strings to strings")


def _require_merge_timestamp(value: object, path: str) -> None:
    if not isinstance(value, str):
        raise ValueError(f"{path} must be a timestamp string")
    logical_match = _re.fullmatch(r"nwts:(0|[1-9][0-9]*)", value)
    if logical_match is not None:
        return
    if _re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", value) is None:
        raise ValueError(f"{path} must be a canonical merge timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"{path} must be a valid timestamp string") from exc
    if parsed.isoformat(timespec="milliseconds").replace("+00:00", "Z") != value:
        raise ValueError(f"{path} must be a canonical merge timestamp")


def _require_timestamp_map(value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    for key, timestamp in value.items():
        _require_merge_timestamp(timestamp, f"{path}.{key}")


def _require_nested_timestamp_map(value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    for key, timestamps in value.items():
        _require_timestamp_map(timestamps, f"{path}.{key}")


def _require_triple_timestamp_map(value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    for key, nested in value.items():
        _require_nested_timestamp_map(nested, f"{path}.{key}")


def _require_holding_location_map(value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    for snapshot_id, accounts in value.items():
        if not isinstance(accounts, dict):
            raise ValueError(f"{path}.{snapshot_id} must be an object")
        for account_id, holdings in accounts.items():
            if not isinstance(holdings, dict):
                raise ValueError(f"{path}.{snapshot_id}.{account_id} must be an object")
            for holding_id, location in holdings.items():
                location_path = f"{path}.{snapshot_id}.{account_id}.{holding_id}"
                if not isinstance(location, dict):
                    raise ValueError(f"{location_path} must be an object")
                asset_class_id = location.get("assetClassId")
                if asset_class_id is not None and not isinstance(asset_class_id, str):
                    raise ValueError(f"{location_path}.assetClassId must be a string or null")
                if "assetClassId" not in location:
                    raise ValueError(f"{location_path}.assetClassId is required")
                _require_merge_timestamp(location.get("timestamp"), f"{location_path}.timestamp")


def _require_networth_merge_meta(value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    for field in ("topLevel", "snapshots", "entityTombstones", "collectionOrders"):
        if field in value:
            _require_timestamp_map(value[field], f"{path}.{field}")
    for field in ("snapshotFields", "groupTagWeights", "entityFields"):
        if field in value:
            _require_nested_timestamp_map(value[field], f"{path}.{field}")
    if "snapshotMapFields" in value:
        _require_triple_timestamp_map(value["snapshotMapFields"], f"{path}.snapshotMapFields")
    if "holdingLocations" in value:
        _require_holding_location_map(value["holdingLocations"], f"{path}.holdingLocations")


def _require_weight_map(value: object, path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    for group, weights in value.items():
        if not isinstance(weights, dict):
            raise ValueError(f"{path}.{group} must be an object")
        for tag, weight in weights.items():
            _require_number(weight, f"{path}.{group}.{tag}")
            if weight < 0:
                raise ValueError(f"{path}.{group}.{tag} must be nonnegative")
        ownership_sum = sum(weight for weight in weights.values() if weight < 1)
        if ownership_sum > 1 + 1e-9:
            raise ValueError(f"{path}.{group} ownership weights must total at most 1")


def _require_unique_present_ids(items: list, path: str) -> None:
    ids = [item.get("id") for item in items if isinstance(item, dict) and item.get("id")]
    if len(ids) != len(set(ids)):
        raise ValueError(f"{path} contains duplicate IDs")


def _networth_snapshot_day(snapshot: dict) -> str | None:
    label = snapshot.get("label")
    date = snapshot.get("date")
    parsed = []
    for value, pattern in ((label, "%d/%m/%Y"), (date, "%Y-%m-%d")):
        if not value:
            parsed.append(None)
            continue
        try:
            parsed.append(datetime.strptime(value, pattern).date().isoformat())
        except (TypeError, ValueError):
            return None
    label_day, date_day = parsed
    if label_day and date_day and label_day != date_day:
        return None
    return label_day or date_day


def _require_iso_day(value: object, path: str) -> None:
    if not isinstance(value, str):
        raise ValueError(f"{path} must be an ISO calendar date")
    try:
        parsed = datetime.strptime(value, "%Y-%m-%d").date().isoformat()
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{path} must be an ISO calendar date") from exc
    if parsed != value:
        raise ValueError(f"{path} must be an ISO calendar date")


_CATEGORY_IDENTITY_PREFIX = "category-v2:"
_NETWORTH_ENTITY_IDENTITY_PREFIX = "entity-v2:"


def _category_identity_key(person: object, category: object) -> str:
    return _CATEGORY_IDENTITY_PREFIX + json.dumps(
        [str(person or ""), str(category or "")], ensure_ascii=False, separators=(",", ":")
    )


def _parse_category_identity_key(key: object) -> tuple[str, str] | None:
    if not isinstance(key, str) or not key.startswith(_CATEGORY_IDENTITY_PREFIX):
        return None
    try:
        value = json.loads(key[len(_CATEGORY_IDENTITY_PREFIX) :])
    except json.JSONDecodeError:
        return None
    if not isinstance(value, list) or len(value) != 2 or any(not isinstance(item, str) for item in value):
        return None
    return value[0], value[1]


def _networth_entity_identity_path(segments: list[list[str]]) -> str:
    if not isinstance(segments, list) or any(
        not isinstance(segment, list) or len(segment) != 2 or any(not isinstance(part, str) for part in segment)
        for segment in segments
    ):
        raise ValueError("Net Worth entity identity must be typed string segments")
    return _NETWORTH_ENTITY_IDENTITY_PREFIX + json.dumps(segments, ensure_ascii=False, separators=(",", ":"))


def _networth_entity_child_segments(parent_segments, kind, entity_id):
    return [*[list(segment) for segment in parent_segments], [str(kind), str(entity_id)]]


def _networth_collection_identity_path(parent_segments, kind):
    return _networth_entity_identity_path(_networth_entity_child_segments(parent_segments, "collection", kind))


def _networth_entity_path_kinds_are_valid(segments, *, collection=False):
    kinds = [segment[0] for segment in segments]
    valid = (
        (
            ["snapshot", "collection"],
            ["snapshot", "account", "collection"],
            ["snapshot", "account", "assetClass", "collection"],
        )
        if collection
        else (
            ["snapshot"],
            ["snapshot", "account"],
            ["snapshot", "cashflow"],
            ["snapshot", "account", "assetClass"],
            ["snapshot", "account", "assetClass", "holding"],
        )
    )
    if kinds not in valid:
        return False
    if not collection:
        return True
    expected = {
        2: {"account", "cashflow"},
        3: {"assetClass"},
        4: {"holding"},
    }
    return segments[-1][1] in expected[len(segments)]


def _parse_canonical_networth_entity_path(key, *, collection=False):
    if not isinstance(key, str) or not key.startswith(_NETWORTH_ENTITY_IDENTITY_PREFIX):
        return None
    try:
        segments = json.loads(key[len(_NETWORTH_ENTITY_IDENTITY_PREFIX) :])
        _networth_entity_identity_path(segments)
        return segments if _networth_entity_path_kinds_are_valid(segments, collection=collection) else None
    except (TypeError, ValueError, json.JSONDecodeError):
        return None


def _legacy_networth_entity_path(segments):
    return "/".join(f"{kind}:{entity_id}" for kind, entity_id in segments)


def _legacy_networth_collection_path(parent_segments, kind):
    return f"{_legacy_networth_entity_path(parent_segments)}/{kind}"


def _parse_legacy_networth_entity_path(key, *, collection=False):
    if not isinstance(key, str) or not key:
        return None
    parts = key.split("/")
    collection_kind = parts.pop() if collection else None
    segments = []
    for part in parts:
        separator = part.find(":")
        if separator <= 0 or separator == len(part) - 1:
            return None
        segments.append([part[:separator], part[separator + 1 :]])
    kinds = [segment[0] for segment in segments]
    valid_entity_kinds = (
        ["snapshot"],
        ["snapshot", "account"],
        ["snapshot", "cashflow"],
        ["snapshot", "account", "assetClass"],
        ["snapshot", "account", "assetClass", "holding"],
    )
    if kinds not in valid_entity_kinds:
        return None
    if collection:
        allowed = (
            (len(kinds) == 1 and collection_kind in {"account", "cashflow"})
            or (kinds[-1] == "account" and collection_kind == "assetClass")
            or (kinds[-1] == "assetClass" and collection_kind == "holding")
        )
        if not allowed:
            return None
        return _networth_entity_child_segments(segments, "collection", collection_kind)
    return segments


def _assert_networth_entity_metadata(configs):
    values = configs if isinstance(configs, list) else [configs]
    entity_candidates = {}
    collection_candidates = {}

    def add_candidate(target, legacy_key, canonical_key):
        target.setdefault(legacy_key, set()).add(canonical_key)

    def visit_collection(parent_segments, kind, rows):
        add_candidate(
            collection_candidates,
            _legacy_networth_collection_path(parent_segments, kind),
            _networth_collection_identity_path(parent_segments, kind),
        )
        for row in rows or []:
            if not isinstance(row, dict) or not row.get("id"):
                continue
            segments = _networth_entity_child_segments(parent_segments, kind, row["id"])
            add_candidate(
                entity_candidates,
                _legacy_networth_entity_path(segments),
                _networth_entity_identity_path(segments),
            )
            if kind == "account":
                visit_collection(segments, "assetClass", row.get("assetClasses"))
            elif kind == "assetClass":
                visit_collection(segments, "holding", row.get("holdings"))

    for config in values:
        if not isinstance(config, dict):
            continue
        for snapshot in config.get("snapshots") or []:
            if not isinstance(snapshot, dict) or not snapshot.get("id"):
                continue
            snapshot_segments = [["snapshot", str(snapshot["id"])]]
            add_candidate(
                entity_candidates,
                _legacy_networth_entity_path(snapshot_segments),
                _networth_entity_identity_path(snapshot_segments),
            )
            visit_collection(snapshot_segments, "account", snapshot.get("accounts"))
            visit_collection(snapshot_segments, "cashflow", snapshot.get("cashflows"))

    def check(source, candidates, *, collection=False, destructive=False):
        for key in source or {}:
            if _parse_canonical_networth_entity_path(key, collection=collection) is not None:
                continue
            candidate_count = len(candidates.get(key, set()))
            if candidate_count > 1 or (destructive and candidate_count > 0):
                raise ValueError("Net Worth entity metadata contains an ambiguous legacy identity")
            if _parse_legacy_networth_entity_path(key, collection=collection) is None:
                raise ValueError("Net Worth entity metadata contains an unparseable legacy identity")

    for config in values:
        meta = config.get("_mergeMeta") if isinstance(config, dict) else None
        if not isinstance(meta, dict):
            continue
        check(meta.get("entityFields"), entity_candidates)
        check(meta.get("entityTombstones"), entity_candidates, destructive=True)
        check(meta.get("collectionOrders"), collection_candidates, collection=True)


def _migrate_networth_entity_metadata(config):
    _assert_networth_entity_metadata(config)


def _migrate_networth_config(value: object) -> object:
    if not isinstance(value, dict):
        return config_store._json_clone(value)
    migrated = config_store._json_clone(value)
    schema_version = migrated.get("schemaVersion")
    if "schemaVersion" in migrated and schema_version != _NETWORTH_SCHEMA_VERSION:
        raise ValueError("networth.schemaVersion is unsupported")
    migrated["schemaVersion"] = _NETWORTH_SCHEMA_VERSION
    snapshots = migrated.get("snapshots") or []
    if isinstance(migrated.get("availableTags"), list):
        migrated["availableTags"] = list(dict.fromkeys(migrated["availableTags"]))

    used_snapshot_ids = {
        snapshot.get("id")
        for snapshot in snapshots
        if isinstance(snapshot, dict) and isinstance(snapshot.get("id"), str) and snapshot.get("id")
    }
    snapshot_tombstones = migrated.get("snapshotTombstones") or {}
    for snapshot in snapshots:
        if not isinstance(snapshot, dict) or snapshot.get("id"):
            continue
        day = _networth_snapshot_day(snapshot)
        if day is None:
            raise ValueError("legacy Net Worth snapshot date is invalid")
        snapshot_id = f"legacy-snapshot:{day}"
        if snapshot_id in used_snapshot_ids or (
            isinstance(snapshot_tombstones, dict) and snapshot_id in snapshot_tombstones
        ):
            raise ValueError("legacy Net Worth snapshot identity collides with existing history")
        snapshot["id"] = snapshot_id
        used_snapshot_ids.add(snapshot_id)

    entity_tombstones = (migrated.get("_mergeMeta") or {}).get("entityTombstones") or {}

    def assign_legacy_ids(rows: object, prefix: str, parent_segments, kind: str) -> None:
        if not isinstance(rows, list):
            return
        used_ids = {
            row.get("id") for row in rows if isinstance(row, dict) and isinstance(row.get("id"), str) and row.get("id")
        }
        for index, row in enumerate(rows):
            if not isinstance(row, dict) or row.get("id"):
                continue
            row_id = f"{prefix}:{index}"
            segments = _networth_entity_child_segments(parent_segments, kind, row_id)
            tombstoned = isinstance(entity_tombstones, dict) and (
                _networth_entity_identity_path(segments) in entity_tombstones
                or _legacy_networth_entity_path(segments) in entity_tombstones
            )
            if row_id in used_ids or tombstoned:
                raise ValueError("legacy Net Worth entity identity collides with existing history")
            row["id"] = row_id
            used_ids.add(row_id)

    for snapshot in snapshots:
        if not isinstance(snapshot, dict) or not snapshot.get("id"):
            continue
        snapshot_segments = [["snapshot", str(snapshot["id"])]]
        assign_legacy_ids(
            snapshot.get("cashflows"),
            f"legacy-cashflow:{snapshot['id']}",
            snapshot_segments,
            "cashflow",
        )
        assign_legacy_ids(
            snapshot.get("accounts"),
            f"legacy-account:{snapshot['id']}",
            snapshot_segments,
            "account",
        )
        for account in snapshot.get("accounts") or []:
            if not isinstance(account, dict) or not account.get("id"):
                continue
            account_segments = _networth_entity_child_segments(snapshot_segments, "account", account["id"])
            assign_legacy_ids(
                account.get("assetClasses"),
                f"legacy-asset-class:{account['id']}",
                account_segments,
                "assetClass",
            )
            for asset_class in account.get("assetClasses") or []:
                if not isinstance(asset_class, dict) or not asset_class.get("id"):
                    continue
                class_segments = _networth_entity_child_segments(account_segments, "assetClass", asset_class["id"])
                assign_legacy_ids(
                    asset_class.get("holdings"),
                    f"legacy-holding:{asset_class['id']}",
                    class_segments,
                    "holding",
                )

    group_splits = migrated.get("groupSplits")
    if isinstance(group_splits, dict) and not migrated.get("groupTagWeights"):
        migrated["groupTagWeights"] = config_store._json_clone(group_splits)
        dated_snapshots = [snapshot for snapshot in snapshots if isinstance(snapshot, dict)]
        if dated_snapshots:
            latest = max(dated_snapshots, key=lambda snapshot: _networth_snapshot_day(snapshot) or "")
            group_tags = latest.setdefault("groupTags", {})
            for group, splits in group_splits.items():
                tags = group_tags.setdefault(group, [])
                for tag in splits:
                    if tag not in tags:
                        tags.append(tag)
    migrated.pop("groupSplits", None)
    migrated.setdefault("groupTagWeights", {})

    for snapshot in snapshots:
        if not isinstance(snapshot, dict):
            continue
        for field in ("groupTags", "categoryTags"):
            memberships = snapshot.get(field)
            if isinstance(memberships, dict):
                for key, tags in memberships.items():
                    if isinstance(tags, list):
                        memberships[key] = list(dict.fromkeys(tags))
        for account in snapshot.get("accounts") or []:
            if isinstance(account, dict) and isinstance(account.get("tags"), list):
                account["tags"] = list(dict.fromkeys(account["tags"]))
        day = _networth_snapshot_day(snapshot)
        if day:
            snapshot["date"] = day
            snapshot["label"] = datetime.strptime(day, "%Y-%m-%d").strftime("%d/%m/%Y")
        hierarchy_pairs = []
        for account in snapshot.get("accounts") or []:
            if not isinstance(account, dict):
                continue
            legacy_currency = str(account.get("currency") or "").strip().upper()
            legacy_value = account.get("currentValue")
            structured_source = bool(account.get("cashKnown")) or (
                isinstance(account.get("cash"), (int, float))
                and not isinstance(account.get("cash"), bool)
                and account.get("cash") != 0
            )
            if not structured_source:
                structured_source = any(
                    isinstance(holding, dict)
                    and (
                        bool(str(holding.get("ticker") or "").strip())
                        or any(
                            isinstance(holding.get(field), (int, float))
                            and not isinstance(holding.get(field), bool)
                            and math.isfinite(holding[field])
                            and holding[field] != 0
                            for field in ("qty", "costBasis", "currentValue")
                        )
                    )
                    for asset_class in account.get("assetClasses") or []
                    if isinstance(asset_class, dict)
                    for holding in asset_class.get("holdings") or []
                )
            direct_currencies = {
                str(currency or "").strip().upper()
                for currency in [
                    account.get("baseCurrency"),
                    legacy_currency,
                    migrated.get("baseCurrency"),
                    *(migrated.get("displayCurrencies") or []),
                ]
                if isinstance(currency, str) and _re.fullmatch(r"[A-Z]{3}", str(currency).strip().upper())
            }
            manual_balances_present = isinstance(account.get("manualBalances"), dict)
            has_direct_source = any(
                isinstance(account.get(currency), (int, float))
                and not isinstance(account.get(currency), bool)
                and math.isfinite(account[currency])
                for currency in direct_currencies
            )
            has_nonzero_direct_source = any(
                isinstance(account.get(currency), (int, float))
                and not isinstance(account.get(currency), bool)
                and math.isfinite(account[currency])
                and account[currency] != 0
                for currency in direct_currencies
            )
            should_promote_legacy_value = not manual_balances_present and (
                not has_direct_source or (legacy_value != 0 and not has_nonzero_direct_source)
            )
            if (
                account.get("mode") != "structured"
                and _re.fullmatch(r"[A-Z]{3}", legacy_currency)
                and isinstance(legacy_value, (int, float))
                and not isinstance(legacy_value, bool)
                and math.isfinite(legacy_value)
                and should_promote_legacy_value
                and not structured_source
            ):
                account["mode"] = "manual"
                account["baseCurrency"] = legacy_currency
                account[legacy_currency] = legacy_value
            if (
                account.get("mode") != "structured"
                and not structured_source
                and not isinstance(account.get("manualBalances"), dict)
            ):
                legacy_balance_entries = []
                for currency, balance in account.items():
                    if (
                        isinstance(currency, str)
                        and _re.fullmatch(r"[A-Z]{3}", currency)
                        and isinstance(balance, (int, float))
                        and not isinstance(balance, bool)
                        and math.isfinite(balance)
                    ):
                        legacy_balance_entries.append((currency, balance))
                if any(balance != 0 for _, balance in legacy_balance_entries):
                    legacy_balance_entries = [
                        (currency, balance) for currency, balance in legacy_balance_entries if balance != 0
                    ]
                legacy_balances = dict(legacy_balance_entries)
                if legacy_balances:
                    account["manualBalances"] = legacy_balances
            pair = (str(account.get("person") or ""), str(account.get("category") or ""))
            if pair not in hierarchy_pairs:
                hierarchy_pairs.append(pair)

        def canonical_category_key(key: object, field: str, pairs=hierarchy_pairs) -> str:
            parsed = _parse_category_identity_key(key)
            matches = [parsed] if parsed else [pair for pair in pairs if f"{pair[0]}::{pair[1]}" == key]
            if len(matches) != 1:
                raise ValueError(f"networth.{field} contains an ambiguous legacy key")
            return _category_identity_key(*matches[0])

        for field in ("categoryTags", "categoryAssetClasses"):
            category_map = snapshot.get(field)
            if category_map is None:
                continue
            canonical = {}
            for key, item in category_map.items():
                canonical_key = canonical_category_key(key, field)
                if canonical_key in canonical and canonical[canonical_key] != item:
                    raise ValueError(f"networth.{field} contains conflicting entries")
                canonical[canonical_key] = item
            snapshot[field] = canonical

        snapshot_id = snapshot.get("id")
        snapshot_meta = (
            (((migrated.get("_mergeMeta") or {}).get("snapshotMapFields") or {}).get(snapshot_id) or {})
            if snapshot_id
            else {}
        )
        for field in ("categoryTags", "categoryAssetClasses"):
            entry_meta = snapshot_meta.get(field)
            if not isinstance(entry_meta, dict):
                continue
            canonical_meta = {}
            for key, timestamp in entry_meta.items():
                canonical_key = canonical_category_key(key, f"_mergeMeta.snapshotMapFields.{field}")
                canonical_meta[canonical_key] = config_store._latest_timestamp(
                    canonical_meta.get(canonical_key), timestamp
                )
            snapshot_meta[field] = canonical_meta
    _migrate_networth_entity_metadata(migrated)
    return migrated


def _validate_networth_config(value: object) -> None:
    if not isinstance(value, dict):
        raise ValueError("Net Worth config must be an object")
    _require_finite_json(value, "networth")

    schema_version = value.get("schemaVersion")
    if "schemaVersion" in value and schema_version != _NETWORTH_SCHEMA_VERSION:
        raise ValueError("networth.schemaVersion is unsupported")

    _require_currency_code(value.get("baseCurrency"), "networth.baseCurrency")
    base_currency = value.get("baseCurrency") or "EUR"
    currencies = value.get("displayCurrencies", ["EUR", "BRL"])
    _require_string_array(currencies, "networth.displayCurrencies")
    if (
        not currencies
        or any(_re.fullmatch(r"[A-Z]{3}", code) is None for code in currencies)
        or len(currencies) != len(set(currencies))
        or base_currency not in currencies
    ):
        raise ValueError("networth.displayCurrencies must be unique normalized codes containing the base currency")
    if "availableTags" in value:
        _require_string_array(value["availableTags"], "networth.availableTags")
    if "availableAssetClasses" in value:
        _require_string_array(value["availableAssetClasses"], "networth.availableAssetClasses")
    if "rebalanceThreshold" in value:
        _require_number(value["rebalanceThreshold"], "networth.rebalanceThreshold")
        if value["rebalanceThreshold"] < 0 or value["rebalanceThreshold"] > 50:
            raise ValueError("networth.rebalanceThreshold must be between 0 and 50")
    for field in ("groupTagWeights", "groupSplits"):
        if field in value:
            _require_weight_map(value[field], f"networth.{field}")
    if "snapshotTombstones" in value:
        _require_timestamp_map(value["snapshotTombstones"], "networth.snapshotTombstones")
    if "_mergeMeta" in value:
        _require_networth_merge_meta(value["_mergeMeta"], "networth._mergeMeta")

    snapshots = value.get("snapshots", [])
    if not isinstance(snapshots, list):
        raise ValueError("networth.snapshots must be an array")
    if len(snapshots) > _NETWORTH_MAX_SNAPSHOTS:
        raise ValueError("networth.snapshots exceeds the supported limit")
    _require_unique_present_ids(snapshots, "networth.snapshots")
    snapshot_days: set[str] = set()
    for snap_index, snapshot in enumerate(snapshots):
        prefix = f"networth.snapshots[{snap_index}]"
        if not isinstance(snapshot, dict):
            raise ValueError(f"{prefix} must be an object")
        for field in ("id", "date", "label"):
            _require_optional_string(snapshot.get(field), f"{prefix}.{field}")
        if "last_modified_at" in snapshot:
            _require_merge_timestamp(snapshot["last_modified_at"], f"{prefix}.last_modified_at")
        snapshot_day = _networth_snapshot_day(snapshot)
        if (snapshot.get("date") or snapshot.get("label")) and snapshot_day is None:
            raise ValueError(f"{prefix} has an invalid date")
        if snapshot_day in snapshot_days:
            raise ValueError(f"{prefix} duplicates a snapshot date")
        if snapshot_day:
            snapshot_days.add(snapshot_day)
        accounts = snapshot.get("accounts", [])
        cashflows = snapshot.get("cashflows", [])
        if not isinstance(accounts, list):
            raise ValueError(f"{prefix}.accounts must be an array")
        if not isinstance(cashflows, list):
            raise ValueError(f"{prefix}.cashflows must be an array")
        if len(accounts) > _NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT:
            raise ValueError(f"{prefix}.accounts exceeds the supported limit")
        if len(cashflows) > _NETWORTH_MAX_CASHFLOWS_PER_SNAPSHOT:
            raise ValueError(f"{prefix}.cashflows exceeds the supported limit")
        if "groupTags" in snapshot:
            _require_string_array_map(snapshot["groupTags"], f"{prefix}.groupTags")
        if "groupTagWeights" in snapshot:
            _require_weight_map(snapshot["groupTagWeights"], f"{prefix}.groupTagWeights")
        if "categoryTags" in snapshot:
            _require_string_array_map(snapshot["categoryTags"], f"{prefix}.categoryTags")
        if "categoryAssetClasses" in snapshot:
            _require_string_map(snapshot["categoryAssetClasses"], f"{prefix}.categoryAssetClasses")
        if "fxRatesPartial" in snapshot and snapshot["fxRatesPartial"] is not None:
            partial = snapshot["fxRatesPartial"]
            if not isinstance(partial, dict):
                raise ValueError(f"{prefix}.fxRatesPartial must be an object")
            for field in ("missingPairs", "missingCashflowIds"):
                if field in partial:
                    _require_string_array(partial[field], f"{prefix}.fxRatesPartial.{field}")
            for pair in partial.get("missingPairs", []):
                _require_currency_pair(pair, f"{prefix}.fxRatesPartial.missingPairs")
            _require_optional_string(partial.get("fetchedAt"), f"{prefix}.fxRatesPartial.fetchedAt")
        _require_unique_present_ids(accounts, f"{prefix}.accounts")
        _require_unique_present_ids(cashflows, f"{prefix}.cashflows")
        totals = snapshot.get("totals", {})
        if not isinstance(totals, dict):
            raise ValueError(f"{prefix}.totals must be an object")
        for currency, total in totals.items():
            _require_currency_code(currency, f"{prefix}.totals currency")
            _require_optional_number(total, f"{prefix}.totals.{currency}")
        fx_rates = snapshot.get("fxRates", {})
        if not isinstance(fx_rates, dict):
            raise ValueError(f"{prefix}.fxRates must be an object")
        for pair, quote in fx_rates.items():
            _require_currency_pair(pair, f"{prefix}.fxRates.{pair}")
            rate = quote.get("rate") if isinstance(quote, dict) else quote
            _require_optional_number(rate, f"{prefix}.fxRates.{pair}.rate")
            if rate is None or rate <= 0:
                raise ValueError(f"{prefix}.fxRates.{pair}.rate must be positive")
            if isinstance(quote, dict):
                for field in ("date", "requestedDate"):
                    _require_optional_string(quote.get(field), f"{prefix}.fxRates.{pair}.{field}")
                if "pair" in quote:
                    _require_currency_pair(quote["pair"], f"{prefix}.fxRates.{pair}.pair")
                _require_currency_code(quote.get("targetCurrency"), f"{prefix}.fxRates.{pair}.targetCurrency")
                _require_quote_provenance(pair, quote, snapshot_day, f"{prefix}.fxRates.{pair}")
        broker_bindings: set[tuple[str, str]] = set()
        statement_deliveries: set[str] = set()
        for account_index, account in enumerate(accounts):
            account_prefix = f"{prefix}.accounts[{account_index}]"
            if not isinstance(account, dict):
                raise ValueError(f"{account_prefix} must be an object")
            _require_optional_string(account.get("id"), f"{account_prefix}.id")
            for field in ("name", "person", "category", "assetClass"):
                _require_optional_string(account.get(field), f"{account_prefix}.{field}")
            if "mode" in account:
                _require_enum(account["mode"], {"manual", "structured"}, f"{account_prefix}.mode")
            if "rebalanceMode" in account:
                _require_enum(account["rebalanceMode"], {"invest", "full"}, f"{account_prefix}.rebalanceMode")
            if "targetMode" in account:
                _require_enum(account["targetMode"], {"pct", "cash"}, f"{account_prefix}.targetMode")
            for field in ("baseCurrency", "cashCurrency"):
                _require_currency_code(account.get(field), f"{account_prefix}.{field}")
            if "tags" in account:
                _require_string_array(account["tags"], f"{account_prefix}.tags")
            if "cashKnown" in account and not isinstance(account["cashKnown"], bool):
                raise ValueError(f"{account_prefix}.cashKnown must be a boolean")
            if account.get("cashTarget") is not None:
                cash_target = account["cashTarget"]
                target_path = f"{account_prefix}.cashTarget"
                if not isinstance(cash_target, dict) or set(cash_target) != {"amount", "currency"}:
                    raise ValueError(f"{target_path} must contain amount and currency")
                if isinstance(cash_target["amount"], int) and abs(cash_target["amount"]) > sys.float_info.max:
                    raise ValueError(f"{target_path}.amount must be a finite number")
                _require_number(cash_target["amount"], f"{target_path}.amount")
                if cash_target["amount"] < 0:
                    raise ValueError(f"{target_path}.amount must be nonnegative")
                if cash_target["currency"] is None:
                    raise ValueError(f"{target_path}.currency is required")
                _require_currency_code(cash_target["currency"], f"{target_path}.currency")
            if "appliedImportIds" in account:
                _require_string_array(account["appliedImportIds"], f"{account_prefix}.appliedImportIds")
                for statement_id in account["appliedImportIds"]:
                    delivery = statement_id.strip()
                    if not delivery:
                        continue
                    if delivery in statement_deliveries:
                        raise ValueError(f"{prefix} contains duplicate broker statement delivery ownership")
                    statement_deliveries.add(delivery)
            if "brokerBinding" in account and account["brokerBinding"] is not None:
                binding = account["brokerBinding"]
                if not isinstance(binding, dict):
                    raise ValueError(f"{account_prefix}.brokerBinding must be an object")
                for field in ("provider", "accountId"):
                    _require_optional_string(binding.get(field), f"{account_prefix}.brokerBinding.{field}")
                provider = (binding.get("provider") or "").strip()
                provider_account_id = (binding.get("accountId") or "").strip()
                if provider and provider_account_id:
                    binding_key = (provider, provider_account_id)
                    if binding_key in broker_bindings:
                        raise ValueError(f"{prefix} contains duplicate broker binding ownership")
                    broker_bindings.add(binding_key)
            for field in ("cash", "costBasis"):
                _require_optional_number(account.get(field), f"{account_prefix}.{field}")
            if "manualBalances" in account:
                manual_balances = account["manualBalances"]
                if not isinstance(manual_balances, dict):
                    raise ValueError(f"{account_prefix}.manualBalances must be an object")
                for currency, balance in manual_balances.items():
                    _require_currency_code(currency, f"{account_prefix}.manualBalances currency")
                    _require_optional_number(balance, f"{account_prefix}.manualBalances.{currency}")
                    if balance is None:
                        raise ValueError(f"{account_prefix}.manualBalances.{currency} is required")
            for currency in currencies:
                _require_optional_number(account.get(currency), f"{account_prefix}.{currency}")
            classes = account.get("assetClasses", [])
            if not isinstance(classes, list):
                raise ValueError(f"{account_prefix}.assetClasses must be an array")
            if len(classes) > _NETWORTH_MAX_CLASSES_PER_ACCOUNT:
                raise ValueError(f"{account_prefix}.assetClasses exceeds the supported limit")
            _require_unique_present_ids(classes, f"{account_prefix}.assetClasses")
            account_holding_ids = set()
            account_holding_count = 0
            for class_index, asset_class in enumerate(classes):
                class_prefix = f"{account_prefix}.assetClasses[{class_index}]"
                if not isinstance(asset_class, dict):
                    raise ValueError(f"{class_prefix} must be an object")
                _require_optional_string(asset_class.get("id"), f"{class_prefix}.id")
                for field in ("name", "targetType"):
                    _require_optional_string(asset_class.get(field), f"{class_prefix}.{field}")
                if "placeholder" in asset_class and not isinstance(asset_class["placeholder"], bool):
                    raise ValueError(f"{class_prefix}.placeholder must be a boolean")
                _require_optional_number(asset_class.get("target"), f"{class_prefix}.target")
                holdings = asset_class.get("holdings", [])
                if not isinstance(holdings, list):
                    raise ValueError(f"{class_prefix}.holdings must be an array")
                account_holding_count += len(holdings)
                if account_holding_count > _NETWORTH_MAX_HOLDINGS_PER_ACCOUNT:
                    raise ValueError(f"{account_prefix}.holdings exceeds the supported limit")
                _require_unique_present_ids(holdings, f"{class_prefix}.holdings")
                for holding_index, holding in enumerate(holdings):
                    holding_prefix = f"{class_prefix}.holdings[{holding_index}]"
                    if not isinstance(holding, dict):
                        raise ValueError(f"{holding_prefix} must be an object")
                    _require_optional_string(holding.get("id"), f"{holding_prefix}.id")
                    holding_id = holding.get("id")
                    if holding_id and holding_id in account_holding_ids:
                        raise ValueError(f"{account_prefix} contains duplicate holding IDs")
                    if holding_id:
                        account_holding_ids.add(holding_id)
                        recorded_location = (
                            (
                                ((value.get("_mergeMeta") or {}).get("holdingLocations") or {}).get(snapshot.get("id"))
                                or {}
                            )
                            .get(account.get("id"), {})
                            .get(holding_id)
                        )
                        if recorded_location and recorded_location.get("assetClassId") != asset_class.get("id"):
                            raise ValueError(f"{holding_prefix} conflicts with holding location metadata")
                    for field in ("ticker", "targetType"):
                        _require_optional_string(holding.get(field), f"{holding_prefix}.{field}")
                    _require_currency_code(holding.get("currency"), f"{holding_prefix}.currency")
                    if "costBasisKnown" in holding and not isinstance(holding["costBasisKnown"], bool):
                        raise ValueError(f"{holding_prefix}.costBasisKnown must be a boolean")
                    for field in ("qty", "costBasis", "currentValue", "target"):
                        _require_optional_number(holding.get(field), f"{holding_prefix}.{field}")
        for cashflow_index, cashflow in enumerate(cashflows):
            cashflow_prefix = f"{prefix}.cashflows[{cashflow_index}]"
            if not isinstance(cashflow, dict):
                raise ValueError(f"{cashflow_prefix} must be an object")
            for field in ("id", "date", "currency"):
                _require_optional_string(cashflow.get(field), f"{cashflow_prefix}.{field}")
            if cashflow.get("date"):
                _require_iso_day(cashflow["date"], f"{cashflow_prefix}.date")
            _require_currency_code(cashflow.get("currency"), f"{cashflow_prefix}.currency")
            for field in ("owner", "note", "accountId"):
                _require_optional_string(cashflow.get(field), f"{cashflow_prefix}.{field}")
            if "amount" not in cashflow:
                raise ValueError(f"{cashflow_prefix}.amount is required")
            _require_number(cashflow.get("amount"), f"{cashflow_prefix}.amount")
            fx_rate = cashflow.get("fxRate")
            if fx_rate is not None:
                if not isinstance(fx_rate, dict):
                    raise ValueError(f"{cashflow_prefix}.fxRate must be an object")
                rate = fx_rate.get("rate")
                _require_optional_number(rate, f"{cashflow_prefix}.fxRate.rate")
                if rate is None or rate <= 0:
                    raise ValueError(f"{cashflow_prefix}.fxRate.rate must be positive")
                if "pair" in fx_rate:
                    _require_currency_pair(fx_rate["pair"], f"{cashflow_prefix}.fxRate.pair")
                _require_currency_code(fx_rate.get("targetCurrency"), f"{cashflow_prefix}.fxRate.targetCurrency")
                for field in ("date", "requestedDate"):
                    _require_optional_string(fx_rate.get(field), f"{cashflow_prefix}.fxRate.{field}")
                cashflow_pair = f"{cashflow.get('currency')}/{base_currency}"
                _require_currency_pair(cashflow_pair, f"{cashflow_prefix}.fxRate currency pair")
                _require_quote_provenance(
                    cashflow_pair,
                    fx_rate,
                    cashflow.get("date"),
                    f"{cashflow_prefix}.fxRate",
                )


def _validate_networth_write_config(value: object) -> None:
    document = config_store._strip_config_meta(value)
    _validate_networth_config(document)
    _require_unique_tag_membership(document.get("availableTags", []), "networth.availableTags")
    for snapshot in document.get("snapshots", []):
        for field in ("groupTags", "categoryTags"):
            for key, tags in (snapshot.get(field) or {}).items():
                _require_unique_tag_membership(tags, f"networth.{field}.{key}")
        for account in snapshot.get("accounts", []):
            _require_unique_tag_membership(account.get("tags", []), "networth.account.tags")
            target_mode = "cash" if account.get("targetMode") == "cash" else "pct"
            for asset_class in account.get("assetClasses", []):
                targets = [asset_class.get("target")]
                targets.extend(holding.get("target") for holding in asset_class.get("holdings", []))
                for target in targets:
                    if target is None:
                        continue
                    if target < 0:
                        raise ValueError("networth target must be nonnegative")
                    if target_mode == "pct" and target > 100:
                        raise ValueError("networth percentage target must be between 0 and 100")


def _retain_present_against_absence(
    present_ts: float,
    absence_ts: float,
    absence_wins_tie: bool,
    absence_has_explicit_timestamp: bool,
) -> bool:
    if not absence_has_explicit_timestamp:
        return True
    if present_ts > absence_ts:
        return True
    if present_ts < absence_ts:
        return False
    return not absence_wins_tie


_LEGACY_HOLDING_LOCATION_TIMESTAMP = "1970-01-01T00:00:00.001Z"


def _holding_location_record(record, *, implicit=False):
    if not isinstance(record, dict):
        return None
    asset_class_id = record.get("assetClassId")
    if asset_class_id is not None and not isinstance(asset_class_id, str):
        return None
    timestamp = record.get("timestamp")
    if not config_store._timestamp_value(timestamp):
        return None
    implicit = implicit or timestamp == _LEGACY_HOLDING_LOCATION_TIMESTAMP
    result = {"assetClassId": asset_class_id, "timestamp": timestamp}
    if implicit:
        result["_implicit"] = True
    return result


def _choose_holding_location(current, incoming):
    left = _holding_location_record(current, implicit=isinstance(current, dict) and current.get("_implicit") is True)
    right = _holding_location_record(
        incoming,
        implicit=isinstance(incoming, dict) and incoming.get("_implicit") is True,
    )
    if left is None:
        return right
    if right is None:
        return left
    left_ts = 0 if left.get("_implicit") else config_store._timestamp_value(left["timestamp"])
    right_ts = 0 if right.get("_implicit") else config_store._timestamp_value(right["timestamp"])
    if left_ts != right_ts:
        return left if left_ts > right_ts else right
    if left["assetClassId"] == right["assetClassId"]:
        return right if left.get("_implicit") else left
    if left.get("_implicit") and right.get("_implicit"):
        raise ValueError("Net Worth legacy holding location is ambiguous")
    if bool(left.get("_implicit")) != bool(right.get("_implicit")):
        return right if left.get("_implicit") else left
    if left["assetClassId"] is None or right["assetClassId"] is None:
        return left if left["assetClassId"] is None else right
    return left if left["assetClassId"] <= right["assetClassId"] else right


def _merge_holding_locations(current=None, incoming=None):
    current = current or {}
    incoming = incoming or {}
    result = {}
    snapshot_ids = [*current, *(key for key in incoming if key not in current)]
    for snapshot_id in snapshot_ids:
        current_accounts = current.get(snapshot_id) or {}
        incoming_accounts = incoming.get(snapshot_id) or {}
        account_ids = [*current_accounts, *(key for key in incoming_accounts if key not in current_accounts)]
        for account_id in account_ids:
            current_holdings = current_accounts.get(account_id) or {}
            incoming_holdings = incoming_accounts.get(account_id) or {}
            holding_ids = [*current_holdings, *(key for key in incoming_holdings if key not in current_holdings)]
            for holding_id in holding_ids:
                selected = _choose_holding_location(
                    current_holdings.get(holding_id),
                    incoming_holdings.get(holding_id),
                )
                if selected is None:
                    continue
                result.setdefault(snapshot_id, {}).setdefault(account_id, {})[holding_id] = {
                    "assetClassId": selected["assetClassId"],
                    "timestamp": selected["timestamp"],
                }
    return result


def _flat_live_holdings(config):
    result = {}
    for snapshot in config.get("snapshots") or []:
        if not isinstance(snapshot, dict) or not snapshot.get("id"):
            continue
        for account in snapshot.get("accounts") or []:
            if not isinstance(account, dict) or not account.get("id"):
                continue
            seen = set()
            for asset_class in account.get("assetClasses") or []:
                if not isinstance(asset_class, dict) or not asset_class.get("id"):
                    continue
                for holding in asset_class.get("holdings") or []:
                    if not isinstance(holding, dict) or not holding.get("id"):
                        continue
                    holding_id = str(holding["id"])
                    if holding_id in seen:
                        raise ValueError("Net Worth account contains duplicate holding IDs")
                    seen.add(holding_id)
                    identity = (str(snapshot["id"]), str(account["id"]), holding_id)
                    result[identity] = {
                        "snapshot": snapshot,
                        "account": account,
                        "assetClass": asset_class,
                        "holding": holding,
                        "assetClassId": str(asset_class["id"]),
                    }
    return result


def _holding_location_at(locations, identity):
    snapshot_id, account_id, holding_id = identity
    return ((locations.get(snapshot_id) or {}).get(account_id) or {}).get(holding_id)


def _set_holding_location(locations, identity, location):
    snapshot_id, account_id, holding_id = identity
    locations.setdefault(snapshot_id, {}).setdefault(account_id, {})[holding_id] = location


def _effective_holding_locations(config):
    result = _merge_holding_locations({}, ((config.get("_mergeMeta") or {}).get("holdingLocations") or {}))
    for identity, candidate in _flat_live_holdings(config).items():
        asset_class_id = candidate["assetClassId"]
        existing = _holding_location_at(result, identity)
        if existing and existing.get("assetClassId") != asset_class_id:
            raise ValueError("Net Worth holding location metadata conflicts with live state")
        if not existing:
            _set_holding_location(
                result,
                identity,
                {
                    "assetClassId": asset_class_id,
                    "timestamp": _LEGACY_HOLDING_LOCATION_TIMESTAMP,
                    "_implicit": True,
                },
            )
    return result


def _holding_field_timestamp(meta, identity, candidate, field):
    snapshot_id, account_id, holding_id = identity
    snapshot_fallback = config_store._timestamp_value(
        (((meta or {}).get("snapshotFields") or {}).get(snapshot_id) or {}).get("accounts")
    ) or _snapshot_ts(((meta or {}).get("snapshots") or {}).get(snapshot_id), candidate["snapshot"])
    account_segments = _networth_entity_child_segments([["snapshot", snapshot_id]], "account", account_id)
    account_fallback = _networth_entity_field_ts(meta, account_segments, "assetClasses", snapshot_fallback)
    asset_class_segments = _networth_entity_child_segments(account_segments, "assetClass", candidate["assetClassId"])
    asset_class_fallback = _networth_entity_field_ts(meta, asset_class_segments, "holdings", account_fallback)
    return _networth_entity_field_ts(
        meta,
        _networth_entity_child_segments(asset_class_segments, "holding", holding_id),
        field,
        asset_class_fallback,
    )


def _holding_field_overlays(current, incoming, current_meta, incoming_meta, locations):
    current_holdings = _flat_live_holdings(current)
    incoming_holdings = _flat_live_holdings(incoming)
    result = {}
    for identity in set(current_holdings) | set(incoming_holdings):
        candidates = []
        if identity in current_holdings:
            candidates.append({**current_holdings[identity], "meta": current_meta})
        if identity in incoming_holdings:
            candidates.append({**incoming_holdings[identity], "meta": incoming_meta})
        location = _holding_location_at(locations, identity)
        selected_class_id = location.get("assetClassId") if location else None
        if not isinstance(selected_class_id, str):
            continue
        selected = [candidate for candidate in candidates if candidate["assetClassId"] == selected_class_id]
        displaced = [candidate for candidate in candidates if candidate["assetClassId"] != selected_class_id]
        if not selected or not displaced:
            continue
        fields = set().union(*(candidate["holding"] for candidate in candidates))
        fields.discard("id")
        changes = {}
        for field in fields:
            selected_timestamp = max(
                _holding_field_timestamp(candidate["meta"], identity, candidate, field) for candidate in selected
            )
            winner = None
            winner_timestamp = 0
            for candidate in displaced:
                observed = _holding_field_timestamp(candidate["meta"], identity, candidate, field)
                if observed > selected_timestamp and observed > winner_timestamp:
                    winner = candidate
                    winner_timestamp = observed
            if winner is None:
                continue
            present = field in winner["holding"]
            changes[field] = {
                "present": present,
                **({"value": config_store._json_clone(winner["holding"][field])} if present else {}),
            }
        if changes:
            result[identity] = changes
    return result


def _apply_holding_locations(snapshots, locations, field_overlays=None):
    field_overlays = field_overlays or {}
    for snapshot in snapshots:
        for account in snapshot.get("accounts") or []:
            for asset_class in account.get("assetClasses") or []:
                kept = []
                for holding in asset_class.get("holdings") or []:
                    if not holding.get("id"):
                        kept.append(holding)
                        continue
                    identity = (str(snapshot.get("id")), str(account.get("id")), str(holding["id"]))
                    location = _holding_location_at(locations, identity)
                    if location is None or location.get("assetClassId") == asset_class.get("id"):
                        for field, change in (field_overlays.get(identity) or {}).items():
                            if change["present"]:
                                holding[field] = config_store._json_clone(change["value"])
                            else:
                                holding.pop(field, None)
                        kept.append(holding)
                asset_class["holdings"] = kept
    return snapshots


def _nested_timestamp_map(current=None, incoming=None):
    current = current or {}
    incoming = incoming or {}
    result = {}
    for outer_key in set(current) | set(incoming):
        result[outer_key] = config_store._merge_timestamp_map(
            (current or {}).get(outer_key), (incoming or {}).get(outer_key)
        )
    return result


def _triple_timestamp_map(current=None, incoming=None):
    current = current or {}
    incoming = incoming or {}
    return {
        outer_key: _nested_timestamp_map(current.get(outer_key), incoming.get(outer_key))
        for outer_key in set(current) | set(incoming)
    }


def _by_id(items):
    result = {}
    for item in items or []:
        if isinstance(item, dict) and item.get("id"):
            result[item["id"]] = item
    return result


def _networth_entity_field_ts(meta, segments, field, fallback) -> float:
    fields = (meta or {}).get("entityFields") or {}
    canonical = config_store._timestamp_value((fields.get(_networth_entity_identity_path(segments)) or {}).get(field))
    legacy = config_store._timestamp_value((fields.get(_legacy_networth_entity_path(segments)) or {}).get(field))
    return max(canonical, legacy) or fallback


def _networth_entity_field_has_ts(meta, segments, field) -> bool:
    fields = (meta or {}).get("entityFields") or {}
    return field in (fields.get(_networth_entity_identity_path(segments)) or {}) or field in (
        fields.get(_legacy_networth_entity_path(segments)) or {}
    )


def _merge_networth_entity(
    current,
    incoming,
    current_meta,
    incoming_meta,
    segments,
    current_fallback,
    incoming_fallback,
    incoming_wins_tie=True,
    holding_locations=None,
):
    if not current:
        return config_store._json_clone(incoming)
    if not incoming:
        return config_store._json_clone(current)
    result = {"id": current.get("id") or incoming.get("id")}
    for field in set(current) | set(incoming):
        if field == "id":
            continue
        current_has = field in current
        incoming_has = field in incoming
        current_ts = _networth_entity_field_ts(current_meta, segments, field, current_fallback)
        incoming_ts = _networth_entity_field_ts(incoming_meta, segments, field, incoming_fallback)
        if field == "assetClasses" and (current_has or incoming_has):
            result[field] = _merge_networth_entity_array(
                current.get(field),
                incoming.get(field),
                current_meta,
                incoming_meta,
                segments,
                "assetClass",
                current_ts,
                incoming_ts,
                incoming_wins_tie,
                holding_locations,
            )
        elif field == "holdings" and (current_has or incoming_has):
            result[field] = _merge_networth_entity_array(
                current.get(field),
                incoming.get(field),
                current_meta,
                incoming_meta,
                segments,
                "holding",
                current_ts,
                incoming_ts,
                incoming_wins_tie,
                holding_locations,
            )
        elif current_has and incoming_has:
            result[field] = config_store._json_clone(
                incoming[field]
                if config_store._take_incoming_timestamp(current_ts, incoming_ts, incoming_wins_tie)
                else current[field]
            )
        elif current_has and _retain_present_against_absence(
            current_ts,
            incoming_ts,
            incoming_wins_tie,
            _networth_entity_field_has_ts(incoming_meta, segments, field),
        ):
            result[field] = config_store._json_clone(current[field])
        elif incoming_has and _retain_present_against_absence(
            incoming_ts,
            current_ts,
            not incoming_wins_tie,
            _networth_entity_field_has_ts(current_meta, segments, field),
        ):
            result[field] = config_store._json_clone(incoming[field])
    return result


def _merge_networth_entity_array(
    current_items,
    incoming_items,
    current_meta,
    incoming_meta,
    parent_segments,
    kind,
    current_fallback=0.0,
    incoming_fallback=0.0,
    incoming_wins_tie=True,
    holding_locations=None,
):
    current_rows = current_items if isinstance(current_items, list) else []
    incoming_rows = incoming_items if isinstance(incoming_items, list) else []
    if any(not isinstance(item, dict) or not item.get("id") for item in [*current_rows, *incoming_rows]):
        return config_store._json_clone(
            incoming_rows
            if config_store._take_incoming_timestamp(current_fallback, incoming_fallback, incoming_wins_tie)
            else current_rows
        )
    current = _by_id(current_rows)
    incoming = _by_id(incoming_rows)
    tombstones = config_store._merge_timestamp_map(
        (current_meta or {}).get("entityTombstones"),
        (incoming_meta or {}).get("entityTombstones"),
    )
    rows = {}
    for entity_id in [*current, *(entity_id for entity_id in incoming if entity_id not in current)]:
        segments = _networth_entity_child_segments(parent_segments, kind, entity_id)
        path = _networth_entity_identity_path(segments)
        legacy_path = _legacy_networth_entity_path(segments)
        tombstone = config_store._latest_timestamp(tombstones.get(path), tombstones.get(legacy_path))
        location_overrides_tombstone = False
        if kind == "holding" and tombstone:
            parent_ids = {segment_kind: segment_id for segment_kind, segment_id in parent_segments}
            identity = (
                parent_ids.get("snapshot"),
                parent_ids.get("account"),
                str(entity_id),
            )
            location = _holding_location_at(holding_locations or {}, identity)
            location_overrides_tombstone = (
                location is not None
                and location.get("assetClassId") == parent_ids.get("assetClass")
                and location.get("timestamp") != _LEGACY_HOLDING_LOCATION_TIMESTAMP
                and config_store._timestamp_value(location.get("timestamp")) > config_store._timestamp_value(tombstone)
            )
        if tombstone and not location_overrides_tombstone:
            continue
        rows[entity_id] = _merge_networth_entity(
            current.get(entity_id),
            incoming.get(entity_id),
            current_meta,
            incoming_meta,
            segments,
            current_fallback,
            incoming_fallback,
            incoming_wins_tie,
            holding_locations,
        )
    order_key = _networth_collection_identity_path(parent_segments, kind)
    legacy_order_key = _legacy_networth_collection_path(parent_segments, kind)
    current_orders = (current_meta or {}).get("collectionOrders") or {}
    incoming_orders = (incoming_meta or {}).get("collectionOrders") or {}
    current_order_ts = max(
        config_store._timestamp_value(current_orders.get(order_key)),
        config_store._timestamp_value(current_orders.get(legacy_order_key)),
    )
    incoming_order_ts = max(
        config_store._timestamp_value(incoming_orders.get(order_key)),
        config_store._timestamp_value(incoming_orders.get(legacy_order_key)),
    )
    current_order_ts = current_order_ts or current_fallback
    incoming_order_ts = incoming_order_ts or incoming_fallback
    prefer_incoming = config_store._take_incoming_timestamp(current_order_ts, incoming_order_ts, incoming_wins_tie)
    preferred = incoming_rows if prefer_incoming else current_rows
    secondary = current_rows if prefer_incoming else incoming_rows
    ordered_ids = []
    for item in [*preferred, *secondary]:
        entity_id = item.get("id")
        if entity_id in rows and entity_id not in ordered_ids:
            ordered_ids.append(entity_id)
    return [rows[entity_id] for entity_id in ordered_ids]


def _group_tag_weight_keys(current=None, incoming=None):
    current = current or {}
    incoming = incoming or {}
    keys = []
    for group in set(current) | set(incoming):
        for tag in set(current.get(group) or {}) | set(incoming.get(group) or {}):
            keys.append((group, tag))
    return keys


def _merge_group_tag_weights(
    current=None,
    incoming=None,
    current_meta=None,
    incoming_meta=None,
    incoming_wins_tie=True,
):
    result = {}
    current = current or {}
    incoming = incoming or {}
    current_meta = current_meta or {}
    incoming_meta = incoming_meta or {}
    for group, tag in _group_tag_weight_keys(current, incoming):
        current_has = group in current and tag in (current.get(group) or {})
        incoming_has = group in incoming and tag in (incoming.get(group) or {})
        current_ts = config_store._timestamp_value(
            ((current_meta.get("groupTagWeights") or {}).get(group) or {}).get(tag)
        )
        incoming_ts = config_store._timestamp_value(
            ((incoming_meta.get("groupTagWeights") or {}).get(group) or {}).get(tag)
        )
        pick = None
        if current_has and incoming_has:
            pick = (
                "incoming"
                if config_store._take_incoming_timestamp(current_ts, incoming_ts, incoming_wins_tie)
                else "current"
            )
        elif current_has and not incoming_has:
            pick = (
                "current"
                if _retain_present_against_absence(
                    current_ts,
                    incoming_ts,
                    incoming_wins_tie,
                    tag in ((incoming_meta.get("groupTagWeights") or {}).get(group) or {}),
                )
                else None
            )
        elif not current_has and incoming_has:
            pick = (
                "incoming"
                if _retain_present_against_absence(
                    incoming_ts,
                    current_ts,
                    not incoming_wins_tie,
                    tag in ((current_meta.get("groupTagWeights") or {}).get(group) or {}),
                )
                else None
            )
        if pick:
            result.setdefault(group, {})[tag] = config_store._json_clone(
                incoming[group][tag] if pick == "incoming" else current[group][tag]
            )
    return result


_SNAPSHOT_ENTRY_MAP_FIELDS = {
    "groupTags",
    "categoryTags",
    "categoryAssetClasses",
    "groupTagWeights",
    "fxRates",
}


def _snapshot_map_entries(field, value=None):
    if not isinstance(value, dict):
        return {}
    if field != "groupTagWeights":
        return dict(value)
    result = {}
    for group, tags in value.items():
        if not isinstance(tags, dict):
            continue
        for tag, weight in tags.items():
            result[json.dumps([group, tag], separators=(",", ":"), ensure_ascii=False)] = weight
    return result


def _snapshot_map_from_entries(field, entries):
    if field != "groupTagWeights":
        return dict(entries)
    result = {}
    for encoded_key, weight in entries.items():
        group, tag = json.loads(encoded_key)
        result.setdefault(group, {})[tag] = weight
    return result


def _merge_snapshot_entry_map(
    field,
    current_value,
    incoming_value,
    current_meta,
    incoming_meta,
    snapshot_id,
    current_fallback,
    incoming_fallback,
    incoming_wins_tie=True,
):
    current = _snapshot_map_entries(field, current_value)
    incoming = _snapshot_map_entries(field, incoming_value)
    result = {}
    for key in set(current) | set(incoming):
        current_has = key in current
        incoming_has = key in incoming
        current_entry_meta = (((current_meta or {}).get("snapshotMapFields") or {}).get(snapshot_id) or {}).get(
            field
        ) or {}
        incoming_entry_meta = (((incoming_meta or {}).get("snapshotMapFields") or {}).get(snapshot_id) or {}).get(
            field
        ) or {}
        current_entry_ts = config_store._timestamp_value(current_entry_meta.get(key))
        incoming_entry_ts = config_store._timestamp_value(incoming_entry_meta.get(key))
        current_ts = current_entry_ts or (current_fallback if current_has else 0.0)
        incoming_ts = incoming_entry_ts or (incoming_fallback if incoming_has else 0.0)
        if current_has and incoming_has:
            result[key] = config_store._json_clone(
                incoming[key]
                if config_store._take_incoming_timestamp(current_ts, incoming_ts, incoming_wins_tie)
                else current[key]
            )
        elif current_has and _retain_present_against_absence(
            current_ts,
            incoming_ts,
            incoming_wins_tie,
            key in incoming_entry_meta,
        ):
            result[key] = config_store._json_clone(current[key])
        elif incoming_has and _retain_present_against_absence(
            incoming_ts,
            current_ts,
            not incoming_wins_tie,
            key in current_entry_meta,
        ):
            result[key] = config_store._json_clone(incoming[key])
    return _snapshot_map_from_entries(field, result)


def _snapshot_ts(meta, snapshot) -> float:
    return max(
        config_store._timestamp_value(meta),
        config_store._timestamp_value(snapshot.get("last_modified_at") if isinstance(snapshot, dict) else None),
    )


def _tombstone_comparable_snapshot_ts(meta, snapshot, tombstone_ts) -> float:
    if not tombstone_ts:
        return _snapshot_ts(meta, snapshot)
    return 0.0


def _merge_snapshot(
    current_snapshot,
    incoming_snapshot,
    current_meta=None,
    incoming_meta=None,
    incoming_wins_tie=True,
    holding_locations=None,
):
    if not current_snapshot:
        return config_store._json_clone(incoming_snapshot)
    if not incoming_snapshot:
        return config_store._json_clone(current_snapshot)

    snapshot_id = current_snapshot.get("id") or incoming_snapshot.get("id")
    result = {"id": snapshot_id}
    for field in set(current_snapshot) | set(incoming_snapshot):
        if field == "id":
            continue
        current_has = field in current_snapshot
        incoming_has = field in incoming_snapshot
        current_field_ts = config_store._timestamp_value(
            (((current_meta or {}).get("snapshotFields") or {}).get(current_snapshot.get("id")) or {}).get(field)
        ) or _snapshot_ts(
            ((current_meta or {}).get("snapshots") or {}).get(current_snapshot.get("id")), current_snapshot
        )
        incoming_field_ts = config_store._timestamp_value(
            (((incoming_meta or {}).get("snapshotFields") or {}).get(incoming_snapshot.get("id")) or {}).get(field)
        ) or _snapshot_ts(
            ((incoming_meta or {}).get("snapshots") or {}).get(incoming_snapshot.get("id")), incoming_snapshot
        )
        if current_has and incoming_has:
            if (
                field == "accounts"
                and isinstance(current_snapshot[field], list)
                and isinstance(incoming_snapshot[field], list)
            ):
                result[field] = _merge_networth_entity_array(
                    current_snapshot[field],
                    incoming_snapshot[field],
                    current_meta,
                    incoming_meta,
                    [["snapshot", str(snapshot_id)]],
                    "account",
                    current_field_ts,
                    incoming_field_ts,
                    incoming_wins_tie,
                    holding_locations,
                )
            elif (
                field == "cashflows"
                and isinstance(current_snapshot[field], list)
                and isinstance(incoming_snapshot[field], list)
            ):
                result[field] = _merge_networth_entity_array(
                    current_snapshot[field],
                    incoming_snapshot[field],
                    current_meta,
                    incoming_meta,
                    [["snapshot", str(snapshot_id)]],
                    "cashflow",
                    current_field_ts,
                    incoming_field_ts,
                    incoming_wins_tie,
                    holding_locations,
                )
            elif (
                field in _SNAPSHOT_ENTRY_MAP_FIELDS
                and isinstance(current_snapshot[field], dict)
                and isinstance(incoming_snapshot[field], dict)
            ):
                result[field] = _merge_snapshot_entry_map(
                    field,
                    current_snapshot[field],
                    incoming_snapshot[field],
                    current_meta,
                    incoming_meta,
                    snapshot_id,
                    current_field_ts,
                    incoming_field_ts,
                    incoming_wins_tie,
                )
            else:
                result[field] = config_store._json_clone(
                    incoming_snapshot[field]
                    if config_store._take_incoming_timestamp(current_field_ts, incoming_field_ts, incoming_wins_tie)
                    else current_snapshot[field]
                )
        elif current_has and _retain_present_against_absence(
            current_field_ts,
            incoming_field_ts,
            incoming_wins_tie,
            field in (((incoming_meta or {}).get("snapshotFields") or {}).get(incoming_snapshot.get("id")) or {}),
        ):
            result[field] = config_store._json_clone(current_snapshot[field])
        elif incoming_has and _retain_present_against_absence(
            incoming_field_ts,
            current_field_ts,
            not incoming_wins_tie,
            field in (((current_meta or {}).get("snapshotFields") or {}).get(current_snapshot.get("id")) or {}),
        ):
            result[field] = config_store._json_clone(incoming_snapshot[field])

    merged_ts = config_store._latest_timestamp(
        ((current_meta or {}).get("snapshots") or {}).get(current_snapshot.get("id"))
        or current_snapshot.get("last_modified_at"),
        ((incoming_meta or {}).get("snapshots") or {}).get(incoming_snapshot.get("id"))
        or incoming_snapshot.get("last_modified_at"),
    )
    if merged_ts:
        result["last_modified_at"] = merged_ts
    return result


def _merge_networth(current, incoming):
    current_meta_blob = config_store._config_blob_meta(current)
    incoming_meta_blob = config_store._config_blob_meta(incoming)
    take_incoming_blob = config_store._should_take_incoming(current_meta_blob, incoming_meta_blob)
    current = _migrate_networth_config(config_store._strip_config_meta(current))
    incoming = _migrate_networth_config(config_store._strip_config_meta(incoming))
    if not isinstance(current, dict) or not isinstance(incoming, dict):
        return config_store._with_config_meta(
            incoming if take_incoming_blob else current, incoming_meta_blob if take_incoming_blob else current_meta_blob
        )

    _assert_networth_entity_metadata([current, incoming])

    current_meta = current.get("_mergeMeta") or {}
    incoming_meta = incoming.get("_mergeMeta") or {}
    holding_locations = _merge_holding_locations(
        _effective_holding_locations(current),
        _effective_holding_locations(incoming),
    )
    holding_field_overlays = _holding_field_overlays(
        current,
        incoming,
        current_meta,
        incoming_meta,
        holding_locations,
    )
    tombstones = {}
    for source in (current.get("snapshotTombstones") or {}, incoming.get("snapshotTombstones") or {}):
        for snapshot_id, ts in source.items():
            tombstones[snapshot_id] = config_store._latest_timestamp(tombstones.get(snapshot_id), ts)

    skipped = {"snapshots", "snapshotTombstones", "groupTagWeights", "_mergeMeta", "_meta"}
    merged = config_store._json_clone(current)
    for field, value in incoming.items():
        if field in skipped:
            continue
        current_ts = config_store._timestamp_value((current_meta.get("topLevel") or {}).get(field))
        incoming_ts = config_store._timestamp_value((incoming_meta.get("topLevel") or {}).get(field))
        if field not in current:
            merged[field] = config_store._json_clone(value)
        elif incoming_ts or current_ts:
            if config_store._take_incoming_timestamp(current_ts, incoming_ts, take_incoming_blob):
                merged[field] = config_store._json_clone(value)
        elif take_incoming_blob:
            merged[field] = config_store._json_clone(value)

    merged["groupTagWeights"] = _merge_group_tag_weights(
        current.get("groupTagWeights"),
        incoming.get("groupTagWeights"),
        current_meta,
        incoming_meta,
        take_incoming_blob,
    )
    merged_base_currency = merged.get("baseCurrency")
    merged_display_currencies = merged.get("displayCurrencies")
    if (
        isinstance(merged_base_currency, str)
        and isinstance(merged_display_currencies, list)
        and merged_base_currency not in merged_display_currencies
    ):
        merged["displayCurrencies"] = [*merged_display_currencies, merged_base_currency]

    current_snapshots = _by_id(current.get("snapshots"))
    incoming_snapshots = _by_id(incoming.get("snapshots"))
    snapshots = []
    snapshot_ids = list(current_snapshots)
    snapshot_ids.extend(snapshot_id for snapshot_id in incoming_snapshots if snapshot_id not in current_snapshots)
    for snapshot_id in snapshot_ids:
        current_snapshot = current_snapshots.get(snapshot_id)
        incoming_snapshot = incoming_snapshots.get(snapshot_id)
        tombstone_ts = config_store._timestamp_value(tombstones.get(snapshot_id))
        current_ts = _tombstone_comparable_snapshot_ts(
            (current_meta.get("snapshots") or {}).get(snapshot_id), current_snapshot, tombstone_ts
        )
        incoming_ts = _tombstone_comparable_snapshot_ts(
            (incoming_meta.get("snapshots") or {}).get(snapshot_id), incoming_snapshot, tombstone_ts
        )
        if tombstone_ts and tombstone_ts >= max(current_ts, incoming_ts):
            continue
        snapshots.append(
            _merge_snapshot(
                current_snapshot,
                incoming_snapshot,
                current_meta,
                incoming_meta,
                take_incoming_blob,
                holding_locations,
            )
        )

    surviving_ids = {snapshot.get("id") for snapshot in snapshots if isinstance(snapshot, dict) and snapshot.get("id")}

    def _prune_snap_meta(meta_map):
        if not isinstance(meta_map, dict):
            return meta_map
        return {
            snapshot_id: ts
            for snapshot_id, ts in meta_map.items()
            if snapshot_id in surviving_ids or snapshot_id not in tombstones
        }

    merged["snapshots"] = _apply_holding_locations(snapshots, holding_locations, holding_field_overlays)
    merged["snapshotTombstones"] = tombstones
    merged_entity_fields = _nested_timestamp_map(
        current_meta.get("entityFields"),
        incoming_meta.get("entityFields"),
    )
    merged_entity_tombstones = config_store._merge_timestamp_map(
        current_meta.get("entityTombstones"),
        incoming_meta.get("entityTombstones"),
    )
    merged_collection_orders = config_store._merge_timestamp_map(
        current_meta.get("collectionOrders"),
        incoming_meta.get("collectionOrders"),
    )
    merged_snapshot_map_fields = _prune_snap_meta(
        _triple_timestamp_map(
            current_meta.get("snapshotMapFields"),
            incoming_meta.get("snapshotMapFields"),
        )
    )
    merged["_mergeMeta"] = {
        "topLevel": config_store._merge_timestamp_map(current_meta.get("topLevel"), incoming_meta.get("topLevel")),
        "snapshots": _prune_snap_meta(
            config_store._merge_timestamp_map(current_meta.get("snapshots"), incoming_meta.get("snapshots"))
        ),
        "snapshotFields": _prune_snap_meta(
            _nested_timestamp_map(current_meta.get("snapshotFields"), incoming_meta.get("snapshotFields"))
        ),
        "groupTagWeights": _nested_timestamp_map(
            current_meta.get("groupTagWeights"),
            incoming_meta.get("groupTagWeights"),
        ),
    }
    for field, value in (
        ("entityFields", merged_entity_fields),
        ("entityTombstones", merged_entity_tombstones),
        ("collectionOrders", merged_collection_orders),
        ("snapshotMapFields", merged_snapshot_map_fields),
    ):
        if value or field in current_meta or field in incoming_meta:
            merged["_mergeMeta"][field] = value
    if holding_locations or "holdingLocations" in current_meta or "holdingLocations" in incoming_meta:
        merged["_mergeMeta"]["holdingLocations"] = holding_locations
    merged["_meta"] = incoming_meta_blob if take_incoming_blob else current_meta_blob
    return merged
