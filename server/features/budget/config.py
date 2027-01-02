import hashlib
import json
import math
import re as _re
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from server.features.budget.catalog import (
    BudgetCatalogMetadataConflict,
    budget_library_observation_id,
    merge_budget_catalog_year_metadata,
    validate_budget_catalog_metadata,
    validate_budget_library,
)
from server.features.budget.deletion import (
    BudgetRowDeletionConflict,
    apply_budget_deletion_barriers,
    assert_unambiguous_legacy_budget_deletion,
    expand_budget_row_deletions,
    merge_budget_deletion_events,
    merge_budget_row_deletions,
    observe_budget_deletion_relations,
)
from server.platform import config_store, iso_date

_BUDGET_KEY = "meridian:budget"
_BUDGET_PREVIEW_KEY = "meridian:budget-catalog-preview"
_BUDGET_KEYS = {_BUDGET_KEY, _BUDGET_PREVIEW_KEY}
_LEGACY_BUDGET_RECORD_CLOCK = "1970-01-01T00:00:00.000Z"


def _budget_timestamp_value(value):
    parsed = _parse_budget_timestamp(value)
    if parsed is None:
        return 0
    utc_value = parsed.astimezone(timezone.utc)
    delta = utc_value - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return ((delta.days * 86400 + delta.seconds) * 1_000_000) + delta.microseconds


def _budget_latest_timestamp(a, b):
    return a if _budget_timestamp_value(a) >= _budget_timestamp_value(b) else b


def _merge_budget_timestamp_map(current=None, incoming=None):
    current = current or {}
    incoming = incoming or {}
    return {key: _budget_latest_timestamp(current.get(key), incoming.get(key)) for key in set(current) | set(incoming)}


def _budget_year_meta(entry):
    if isinstance(entry, dict):
        result = dict(entry)
        result["months"] = dict(entry.get("months") or {})
        return result
    if entry:
        return {"__year": entry, "months": {}}
    return {"months": {}}


def _budget_year_schema(year_data):
    if not isinstance(year_data, dict):
        return year_data
    return {key: config_store._json_clone(value) for key, value in year_data.items() if key != "months"}


def _budget_ecmascript_number(value):
    try:
        number = float(value)
    except OverflowError:
        number = -math.inf if value < 0 else math.inf
    if not math.isfinite(number):
        return "null"
    if number == 0:
        return "0"

    sign = "-" if number < 0 else ""
    raw = repr(abs(number)).lower()
    if "e" in raw:
        mantissa, exponent_text = raw.split("e", 1)
        exponent = int(exponent_text)
    else:
        mantissa, exponent = raw, 0
    whole, _, fraction = mantissa.partition(".")
    digits = (whole + fraction).lstrip("0") or "0"
    exponent10 = exponent - len(fraction)
    while len(digits) > 1 and digits.endswith("0"):
        digits = digits[:-1]
        exponent10 += 1

    scientific_exponent = len(digits) + exponent10 - 1
    if -6 <= scientific_exponent < 21:
        decimal_position = len(digits) + exponent10
        if decimal_position <= 0:
            body = f"0.{('0' * -decimal_position)}{digits}"
        elif decimal_position >= len(digits):
            body = f"{digits}{'0' * (decimal_position - len(digits))}"
        else:
            body = f"{digits[:decimal_position]}.{digits[decimal_position:]}"
    else:
        coefficient = digits[0]
        if len(digits) > 1:
            coefficient = f"{coefficient}.{digits[1:]}"
        exponent_sign = "+" if scientific_exponent >= 0 else "-"
        body = f"{coefficient}e{exponent_sign}{abs(scientific_exponent)}"
    return f"{sign}{body}"


def _budget_merge_tie_key(value):
    if value is None:
        return "n"
    if isinstance(value, bool):
        return "b1" if value else "b0"
    if isinstance(value, (int, float)):
        return f"d{_budget_ecmascript_number(value)}"
    if isinstance(value, str):
        return f"s{json.dumps(value, ensure_ascii=True, separators=(',', ':'))}"
    if isinstance(value, list):
        return f"a[{','.join(_budget_merge_tie_key(item) for item in value)}]"
    if isinstance(value, dict):
        encoded = sorted(
            (
                json.dumps(str(key), ensure_ascii=True, separators=(",", ":")),
                _budget_merge_tie_key(item),
            )
            for key, item in value.items()
        )
        return f"o{{{','.join(f'{key}:{item}' for key, item in encoded)}}}"
    return "n"


def _budget_incoming_wins(current, incoming, current_ts=0, incoming_ts=0):
    if incoming_ts != current_ts:
        return incoming_ts > current_ts
    return _budget_merge_tie_key(incoming) >= _budget_merge_tie_key(current)


def _budget_legacy_json_string(value):
    encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return "".join(f"\\u{ord(char):04x}" if 0xD800 <= ord(char) <= 0xDFFF else char for char in encoded)


def _budget_legacy_id_parts(parts):
    encoded = []
    for value in parts:
        if value is None:
            encoded.append("null")
        elif isinstance(value, bool):
            encoded.append("true" if value else "false")
        elif isinstance(value, str):
            encoded.append(_budget_legacy_json_string(value))
        elif isinstance(value, (int, float)):
            encoded.append(_budget_ecmascript_number(value))
        else:
            encoded.append("null")
    return f"[{','.join(encoded)}]"


def _budget_legacy_id(kind, *parts):
    text = _budget_legacy_id_parts(parts)
    digest = 0x811C9DC5
    encoded = text.encode("utf-16-le", errors="surrogatepass")
    for index in range(0, len(encoded), 2):
        digest ^= int.from_bytes(encoded[index : index + 2], "little")
        digest = (digest * 0x01000193) & 0xFFFFFFFF
    alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
    encoded_digest = "0"
    if digest:
        chars = []
        while digest:
            digest, remainder = divmod(digest, 36)
            chars.append(alphabet[remainder])
        encoded_digest = "".join(reversed(chars))
    return f"legacy-{kind}-{encoded_digest}"


def _budget_deletion_definition_id(node, kind, ancestors, financial_type, *, definitions=None):
    return budget_library_observation_id(
        node,
        kind,
        ancestors,
        financial_type,
        legacy_id=_budget_legacy_id,
        encode_json=_budget_legacy_json_string,
        definitions=definitions,
    )


def _budget_deletion_definition_resolver(config):
    definitions = {entry["id"]: entry for entry in (config.get("catalogLibrary") or {}).get("definitions", [])}

    def resolve(node, kind, ancestors, financial_type):
        try:
            return _budget_deletion_definition_id(node, kind, ancestors, financial_type, definitions=definitions)
        except BudgetCatalogMetadataConflict as exc:
            raise BudgetRowDeletionConflict("Conflicting Budget library origin identity") from exc

    return resolve


def _iter_budget_structure_nodes(value):
    for year_data in (value.get("years") or {}).values() if isinstance(value, dict) else ():
        if not isinstance(year_data, dict):
            continue
        for group in year_data.get("groups") or []:
            if not isinstance(group, dict):
                continue
            yield group
            for category in group.get("categories") or []:
                if not isinstance(category, dict):
                    continue
                yield category
                for item in category.get("items") or []:
                    if isinstance(item, dict):
                        yield item


def _migrate_budget_structure_tag_identities(value):
    if not isinstance(value, dict) or not isinstance(value.get("availableTags"), list):
        return value
    had_tag_ids = isinstance(value.get("availableTagIds"), dict)
    prior_ids = value.get("availableTagIds") if had_tag_ids else {}
    live_ids = {
        tag: prior_ids[tag]
        if isinstance(prior_ids.get(tag), str) and prior_ids[tag].strip()
        else _budget_legacy_id("structure-tag", tag)
        for tag in value["availableTags"]
    }
    if had_tag_ids or value["availableTags"]:
        value["availableTagIds"] = live_ids
    for node in _iter_budget_structure_nodes(value):
        if not isinstance(node.get("tags"), list):
            continue
        had_refs = isinstance(node.get("tagRefs"), dict)
        prior_refs = node.get("tagRefs") if had_refs else {}
        refs = {}
        for tag in node["tags"]:
            existing = prior_refs.get(tag)
            live_id = live_ids.get(tag)
            if isinstance(existing, str) and existing.strip():
                refs[tag] = existing
            else:
                refs[tag] = live_id or _budget_legacy_id("structure-tag-orphan", tag)
        node["tagRefs"] = refs
    return value


def _reconcile_budget_structure_tag_identities(value):
    result = _migrate_budget_structure_tag_identities(config_store._json_clone(value))
    if not isinstance(result, dict):
        return result
    live_tags = set(result.get("availableTags") or [])
    live_ids = result.get("availableTagIds") or {}
    for node in _iter_budget_structure_nodes(result):
        if not isinstance(node.get("tags"), list):
            continue
        refs = node.get("tagRefs") if isinstance(node.get("tagRefs"), dict) else {}
        node["tags"] = [
            tag for tag in node["tags"] if tag in live_tags and live_ids.get(tag) and refs.get(tag) == live_ids[tag]
        ]
        node["tagRefs"] = {tag: live_ids[tag] for tag in node["tags"]}
    return result


def _merge_budget_available_tag_state(current, incoming, current_ts, incoming_ts):
    def normalize(value):
        return _migrate_budget_structure_tag_identities(
            {
                "availableTags": config_store._json_clone((value or {}).get("availableTags") or []),
                "availableTagIds": config_store._json_clone((value or {}).get("availableTagIds") or {}),
                "years": {},
            }
        )

    current_state = normalize(current)
    incoming_state = normalize(incoming)
    winner = (
        incoming_state
        if _budget_incoming_wins(current_state, incoming_state, current_ts, incoming_ts)
        else current_state
    )
    return {
        "availableTags": winner["availableTags"],
        "availableTagIds": winner.get("availableTagIds") or {},
    }


def _normalize_budget_schema_year(
    year_data,
    year,
    *,
    fill_missing_ids=True,
    record_clock=_LEGACY_BUDGET_RECORD_CLOCK,
):
    normalized = config_store._json_clone(year_data) or {}
    if not isinstance(normalized.get("schemaTombstones"), dict):
        normalized["schemaTombstones"] = {}
    for group_index, group in enumerate(normalized.get("groups") or []):
        if not isinstance(group, dict):
            continue
        if fill_missing_ids and (not isinstance(group.get("id"), str) or not group["id"].strip()):
            group["id"] = _budget_legacy_id("group", year, group_index, group.get("name") or "")
        if not isinstance(group.get("order"), (int, float)):
            group["order"] = group_index
        if fill_missing_ids and "updatedAt" not in group:
            group["updatedAt"] = record_clock
        for category_index, category in enumerate(group.get("categories") or []):
            if not isinstance(category, dict):
                continue
            if fill_missing_ids and (not isinstance(category.get("id"), str) or not category["id"].strip()):
                category["id"] = _budget_legacy_id(
                    "category", year, group.get("id") or "", category_index, category.get("name") or ""
                )
            if not isinstance(category.get("order"), (int, float)):
                category["order"] = category_index
            if fill_missing_ids and "updatedAt" not in category:
                category["updatedAt"] = record_clock
            for item_index, item in enumerate(category.get("items") or []):
                if not isinstance(item, dict):
                    continue
                if fill_missing_ids and (not isinstance(item.get("id"), str) or not item["id"].strip()):
                    item["id"] = _budget_legacy_id(
                        "item", year, category.get("id") or "", item_index, item.get("name") or ""
                    )
                if not isinstance(item.get("order"), (int, float)):
                    item["order"] = item_index
                if fill_missing_ids and "updatedAt" not in item:
                    item["updatedAt"] = record_clock
    return normalized


def _normalize_legacy_budget_static_signs(year_data):
    if not isinstance(year_data, dict) or year_data.get("type") != "static":
        return
    values = year_data.get("values")
    if not isinstance(values, dict):
        return
    item_types = {}
    for group in year_data.get("groups") or []:
        if not isinstance(group, dict) or group.get("type") not in ("income", "expense", "discretionary"):
            continue
        for category in group.get("categories") or []:
            if not isinstance(category, dict):
                continue
            for item in category.get("items") or []:
                if isinstance(item, dict) and isinstance(item.get("name"), str) and item["name"].strip():
                    item_types[item["name"]] = group["type"]
    for label, series in values.items():
        group_type = item_types.get(label)
        if not isinstance(series, list) or group_type is None:
            continue
        values[label] = [
            number
            if isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number)
            else abs(number)
            if group_type == "income"
            else -abs(number)
            for number in series
        ]


def _ensure_legacy_budget_month(year_data, month):
    if not isinstance(year_data.get("months"), dict):
        year_data["months"] = {}
    if not isinstance(year_data["months"].get(month), dict):
        year_data["months"][month] = {}
    month_data = year_data["months"][month]
    if not isinstance(month_data.get("transactions"), list):
        month_data["transactions"] = []
    for field in (
        "manualEntries",
        "manualEntryItemIds",
        "manualEntryMeta",
        "importBatchTombstones",
        "transactionTombstones",
    ):
        if not isinstance(month_data.get(field), dict):
            month_data[field] = {}
    if not isinstance(month_data.get("imports"), list):
        month_data["imports"] = []
    return month_data


def _relocate_legacy_budget_transactions(config):
    years = config.get("years") if isinstance(config, dict) else None
    if not isinstance(years, dict):
        return
    for source_year, year_data in list(years.items()):
        if not isinstance(year_data, dict) or year_data.get("type") != "dynamic":
            continue
        months = year_data.get("months")
        if not isinstance(months, dict):
            continue
        for source_month, month_data in list(months.items()):
            if not isinstance(month_data, dict) or not isinstance(month_data.get("transactions"), list):
                continue
            retained = []
            for transaction in month_data["transactions"]:
                transaction_date = transaction.get("date") if isinstance(transaction, dict) else None
                if not iso_date._budget_valid_date(transaction_date):
                    retained.append(transaction)
                    continue
                target_year, target_month_text, _ = transaction_date.split("-")
                target_month = str(int(target_month_text))
                if target_year == str(source_year) and target_month == str(source_month):
                    retained.append(transaction)
                    continue
                if target_year not in years:
                    years[target_year] = {
                        "type": "dynamic",
                        "groups": [],
                        "schemaTombstones": {},
                        "months": {},
                    }
                target_year_data = years[target_year]
                if not isinstance(target_year_data, dict) or target_year_data.get("type") != "dynamic":
                    retained.append(transaction)
                    continue
                _ensure_legacy_budget_month(target_year_data, target_month)["transactions"].append(transaction)
            month_data["transactions"] = retained


def _budget_has_pending_legacy_repairs(config):
    for year, year_data in (config.get("years") or {}).items():
        if _re.fullmatch(r"\d{4}", str(year)) is None:
            continue
        if not isinstance(year_data, dict):
            continue
        names = set()
        for group in year_data.get("groups") or []:
            if not isinstance(group, dict):
                continue
            if group.get("type") not in _BUDGET_GROUP_TYPES:
                return True
            if not isinstance(group.get("name"), str) or not group["name"].strip():
                return True
            for category in group.get("categories") or []:
                if not isinstance(category, dict):
                    continue
                if not isinstance(category.get("name"), str) or not category["name"].strip():
                    return True
                for item in category.get("items") or []:
                    name = item.get("name") if isinstance(item, dict) else None
                    if not isinstance(name, str) or not name.strip() or name.strip() in names:
                        return True
                    names.add(name.strip())
        if year_data.get("type") != "dynamic":
            continue
        for month, month_data in (year_data.get("months") or {}).items():
            if _re.fullmatch(r"(?:[1-9]|1[0-2])", str(month)) is None:
                continue
            if not isinstance(month_data, dict):
                continue
            for transaction in month_data.get("transactions") or []:
                transaction_date = transaction.get("date") if isinstance(transaction, dict) else None
                if not iso_date._budget_valid_date(transaction_date):
                    continue
                parsed = date.fromisoformat(transaction_date)
                if parsed.year != int(year) or parsed.month != int(month):
                    return True
    return False


def _canonicalize_budget_savings_groups(config: dict) -> dict:
    for year in (config.get("years") or {}).values():
        if not isinstance(year, dict) or not isinstance(year.get("groups"), list):
            continue
        for group in year["groups"]:
            if not isinstance(group, dict) or group.get("type") != "savings":
                continue
            categories = group.get("categories")
            if not isinstance(categories, list):
                continue
            safe = year.get("type") == "dynamic"
            if year.get("type") == "static" and isinstance(year.get("values"), dict):
                safe = True
                for category in categories:
                    if not isinstance(category, dict) or not isinstance(category.get("items"), list):
                        safe = False
                        break
                    for item in category["items"]:
                        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
                            safe = False
                            break
                        if item["name"] not in year["values"]:
                            continue
                        series = year["values"][item["name"]]
                        if not (
                            isinstance(series, list)
                            and len(series) == 12
                            and all(
                                isinstance(value, (int, float))
                                and not isinstance(value, bool)
                                and math.isfinite(value)
                                and value <= 0
                                for value in series
                            )
                        ):
                            safe = False
                            break
                    if not safe:
                        break
            if safe:
                group["type"] = "expense"
                library = config.get("catalogLibrary")
                definitions = library.get("definitions") if isinstance(library, dict) else None
                if isinstance(definitions, list) and any(
                    isinstance(definition, dict)
                    and definition.get("id") == group.get("libraryDefinitionId")
                    and definition.get("kind") == "group"
                    and definition.get("type") == "savings"
                    for definition in definitions
                ):
                    group.pop("libraryDefinitionId", None)
    return config


def _normalize_budget_config(value, *, apply_deletions=True):
    meta = config_store._config_blob_meta(value)
    had_meta = isinstance(value, dict) and isinstance(value.get("_meta"), dict)
    normalized = config_store._strip_config_meta(value)
    if not isinstance(normalized, dict):
        return normalized
    legacy_identity = normalized.get("schemaVersion") != 2
    if legacy_identity:
        normalized.setdefault("baseCurrency", "EUR")
        normalized.setdefault("fxRates", {})
        normalized.setdefault("fxRatesByDate", {})
        normalized.setdefault("decimals", 0)
        normalized.setdefault("availableTags", [])
        normalized.setdefault("tagHealthWarnings", [])
        normalized.setdefault("imports", {"appliedHashes": []})
        normalized.setdefault("importRules", [])
        normalized.setdefault("yearTombstones", {})
        normalized.setdefault("years", {})
    normalized["schemaVersion"] = 2
    for warning in normalized.get("tagHealthWarnings") or []:
        if not isinstance(warning, dict):
            continue
        if isinstance(warning.get("year"), str) and _re.fullmatch(r"\d{4}", warning["year"]):
            warning["year"] = int(warning["year"])
        if isinstance(warning.get("month"), str) and _re.fullmatch(r"(?:[1-9]|1[0-2])", warning["month"]):
            warning["month"] = int(warning["month"])
    years = normalized.get("years")
    if not isinstance(years, dict):
        return config_store._with_config_meta(normalized, meta) if had_meta else normalized
    for year, year_data in list(years.items()):
        if not isinstance(year_data, dict):
            continue
        merge_meta = normalized.get("_mergeMeta")
        merge_years = merge_meta.get("years") if isinstance(merge_meta, dict) else {}
        year_meta = (merge_years or {}).get(str(year)) if isinstance(merge_years, dict) else None
        if not isinstance(year_meta, dict):
            year_meta = {"__year": year_meta, "months": {}}
        year_clock = (
            year_meta.get("__year")
            if _parse_budget_timestamp(year_meta.get("__year")) is not None
            else _LEGACY_BUDGET_RECORD_CLOCK
        )
        normalized_year = _normalize_budget_schema_year(
            year_data,
            str(year),
            fill_missing_ids=legacy_identity,
            record_clock=year_clock,
        )
        years[year] = normalized_year
        if normalized_year.get("type") == "static":
            static_meta = (
                normalized_year.setdefault("staticValueMeta", {})
                if legacy_identity
                else normalized_year.get("staticValueMeta")
            )
            if legacy_identity and isinstance(static_meta, dict):
                for label, series in (normalized_year.get("values") or {}).items():
                    if not isinstance(series, list):
                        continue
                    stamps = static_meta.get(label)
                    if not isinstance(stamps, list):
                        static_meta[label] = [year_clock] * 12
                    else:
                        static_meta[label] = [year_clock if stamp is None else stamp for stamp in stamps]
            if legacy_identity:
                _normalize_legacy_budget_static_signs(normalized_year)
            continue
        if normalized_year.get("type") != "dynamic" or not isinstance(normalized_year.get("months"), dict):
            continue
        for month, month_data in normalized_year["months"].items():
            if not isinstance(month_data, dict):
                continue
            month_clock = (year_meta.get("months") or {}).get(str(month))
            if _parse_budget_timestamp(month_clock) is None:
                month_clock = year_clock
            manual_meta = (
                month_data.setdefault("manualEntryMeta", {}) if legacy_identity else month_data.get("manualEntryMeta")
            )
            if legacy_identity and isinstance(manual_meta, dict):
                for label in month_data.get("manualEntries") or {}:
                    metadata = manual_meta.get(label)
                    if label not in manual_meta:
                        manual_meta[label] = {"updatedAt": month_clock}
                    elif isinstance(metadata, dict) and "updatedAt" not in metadata and "deletedAt" not in metadata:
                        metadata["updatedAt"] = month_clock
            for index, tx in enumerate(month_data.get("transactions") or []):
                identity_currency = (tx.get("currency") or "") if isinstance(tx, dict) else ""
                if legacy_identity and isinstance(tx, dict) and "currency" not in tx:
                    tx["currency"] = normalized.get("baseCurrency", "EUR")
                if legacy_identity and isinstance(tx, dict) and "updatedAt" not in tx:
                    tx["updatedAt"] = next(
                        (
                            tx.get(field)
                            for field in ("updated_at", "last_modified_at", "created")
                            if _parse_budget_timestamp(tx.get(field)) is not None
                        ),
                        month_clock,
                    )
                if (
                    not legacy_identity
                    or not isinstance(tx, dict)
                    or (isinstance(tx.get("id"), str) and tx["id"].strip())
                ):
                    continue
                tx["id"] = _budget_legacy_id(
                    "transaction",
                    str(year),
                    str(month),
                    index,
                    tx.get("date") or "",
                    tx.get("amount"),
                    identity_currency,
                    tx.get("payee") or "",
                    tx.get("description") or "",
                )
            for index, batch in enumerate(month_data.get("imports") or []):
                if not legacy_identity or not isinstance(batch, dict):
                    continue
                if not isinstance(batch.get("id"), str) or not batch["id"].strip():
                    batch["id"] = _budget_legacy_id(
                        "import-batch",
                        str(year),
                        str(month),
                        index,
                        batch.get("hash") or "",
                        batch.get("importedAt") or "",
                    )
                if "importedAt" not in batch:
                    batch["importedAt"] = month_clock
    if legacy_identity:
        _relocate_legacy_budget_transactions(normalized)
        normalized = _migrate_budget_financial_identity(normalized)
    normalized = _reconcile_budget_financial_identities(normalized, apply_deletions=apply_deletions)
    normalized = _migrate_budget_structure_tag_identities(normalized)
    normalized = _canonicalize_budget_savings_groups(normalized)
    if legacy_identity and _budget_has_pending_legacy_repairs(normalized):
        normalized["schemaVersion"] = 1
    return config_store._with_config_meta(normalized, meta) if had_meta else normalized


def _normalize_budget_warning_periods(value):
    normalized = config_store._json_clone(value)
    cfg = config_store._strip_config_meta(normalized)
    if not isinstance(cfg, dict):
        return normalized
    warnings = cfg.get("tagHealthWarnings", [])
    if not isinstance(warnings, list):
        raise BudgetConfigValidationError("budget tag health warnings are invalid")
    for warning in warnings:
        if not isinstance(warning, dict):
            continue
        if isinstance(warning.get("year"), str) and _re.fullmatch(r"\d{4}", warning["year"]):
            warning["year"] = int(warning["year"])
        if isinstance(warning.get("month"), str) and _re.fullmatch(r"(?:[1-9]|1[0-2])", warning["month"]):
            warning["month"] = int(warning["month"])
    if isinstance(normalized, dict) and isinstance(normalized.get("_meta"), dict):
        return config_store._with_config_meta(cfg, normalized["_meta"])
    return cfg


def _budget_item_maps(year_data):
    by_name = {}
    by_id = {}
    for group in year_data.get("groups") or []:
        if not isinstance(group, dict):
            continue
        for category in group.get("categories") or []:
            if not isinstance(category, dict):
                continue
            for item in category.get("items") or []:
                if not isinstance(item, dict) or not item.get("id") or not item.get("name"):
                    continue
                by_name[item["name"]] = item
                by_id[item["id"]] = item
    return by_name, by_id


def _budget_identity_for_label(identity_map, label, by_name):
    if label in (identity_map or {}):
        return identity_map[label]
    item = by_name.get(label)
    return item.get("id") if item else None


def _migrate_budget_financial_identity(value):
    if not isinstance(value, dict):
        return value
    for year_data in (value.get("years") or {}).values():
        if not isinstance(year_data, dict):
            continue
        by_name, _ = _budget_item_maps(year_data)
        if year_data.get("type") == "static":
            identities = year_data.setdefault("valueItemIds", {})
            if not isinstance(identities, dict):
                continue
            for label in year_data.get("values") or {}:
                if label not in identities:
                    identities[label] = (by_name.get(label) or {}).get("id")
            continue
        for month_data in (year_data.get("months") or {}).values():
            if not isinstance(month_data, dict):
                continue
            identities = month_data.setdefault("manualEntryItemIds", {})
            if isinstance(identities, dict):
                for label in month_data.get("manualEntries") or {}:
                    if label not in identities:
                        identities[label] = (by_name.get(label) or {}).get("id")
            for tx in month_data.get("transactions") or []:
                if not isinstance(tx, dict) or "tagItemId" in tx:
                    continue
                tx["tagItemId"] = (by_name.get(tx.get("tag")) or {}).get("id")
    return value


def _reconcile_budget_static_identities(year_data, by_name, by_id):
    def tie_candidate(record):
        return [
            record["label"],
            record["item_id"],
            record["has_values"],
            record["values"],
            record["has_stamps"],
            record["stamps"],
        ]

    labels = (
        set(year_data.get("values") or {})
        | set(year_data.get("staticValueMeta") or {})
        | set(year_data.get("valueItemIds") or {})
    )
    candidates = {}
    for label in labels:
        has_values = label in (year_data.get("values") or {})
        has_stamps = label in (year_data.get("staticValueMeta") or {})
        item_id = _budget_identity_for_label(year_data.get("valueItemIds"), label, by_name)
        target = (by_id.get(item_id) or {}).get("name") or label
        candidates.setdefault(target, []).append(
            {
                "label": label,
                "item_id": item_id,
                "has_values": has_values,
                "values": (year_data.get("values") or {}).get(label),
                "has_stamps": has_stamps,
                "stamps": (year_data.get("staticValueMeta") or {}).get(label),
            }
        )
    year_data["values"] = {}
    year_data["staticValueMeta"] = {}
    year_data["valueItemIds"] = {}
    for target, records in candidates.items():
        invalid_record = next(
            (
                record
                for record in records
                if record["has_values"]
                and (
                    not isinstance(record["values"], list)
                    or len(record["values"]) != 12
                    or any(
                        isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number)
                        for number in record["values"]
                    )
                )
            ),
            None,
        )
        if invalid_record is not None:
            year_data["values"][target] = config_store._json_clone(invalid_record["values"])
            if invalid_record["has_stamps"]:
                year_data["staticValueMeta"][target] = config_store._json_clone(invalid_record["stamps"])
            year_data["valueItemIds"][target] = invalid_record["item_id"]
            continue
        value_records = [record for record in records if record["has_values"]]
        if not value_records:
            chosen = next((record for record in records if record["label"] == target), None)
            if chosen is None:
                chosen = records[0]
                for record in records[1:]:
                    if _budget_incoming_wins(tie_candidate(chosen), tie_candidate(record)):
                        chosen = record
            if chosen["has_stamps"]:
                year_data["staticValueMeta"][target] = config_store._json_clone(chosen["stamps"])
            year_data["valueItemIds"][target] = chosen["item_id"]
            continue
        live_record = next((record for record in value_records if record["label"] == target), None)
        values = [0] * 12
        stamps = [None] * 12
        for month in range(12):
            chosen = live_record or value_records[0]
            for record in value_records:
                candidate_stamp = (
                    record["stamps"][month]
                    if isinstance(record["stamps"], list) and month < len(record["stamps"])
                    else None
                )
                chosen_stamp = (
                    chosen["stamps"][month]
                    if isinstance(chosen["stamps"], list) and month < len(chosen["stamps"])
                    else None
                )
                candidate_ts = _budget_timestamp_value(candidate_stamp)
                chosen_ts = _budget_timestamp_value(chosen_stamp)
                if candidate_ts > chosen_ts or (
                    candidate_ts == chosen_ts
                    and chosen["label"] != target
                    and record["label"] != target
                    and _budget_incoming_wins(tie_candidate(chosen), tie_candidate(record))
                ):
                    chosen = record
            values[month] = chosen["values"][month]
            stamps[month] = (
                chosen["stamps"][month]
                if isinstance(chosen["stamps"], list) and month < len(chosen["stamps"])
                else None
            )
        year_data["values"][target] = values
        year_data["staticValueMeta"][target] = stamps
        live_identity = next((record["item_id"] for record in records if record["item_id"] in by_id), None)
        year_data["valueItemIds"][target] = live_identity if live_identity is not None else records[0]["item_id"]


def _reconcile_budget_manual_identities(month_data, by_name, by_id):
    def tie_candidate(record):
        return [
            record["label"],
            record["item_id"],
            record["has_value"],
            record["value"],
            record["meta"],
        ]

    labels = (
        set(month_data.get("manualEntries") or {})
        | set(month_data.get("manualEntryMeta") or {})
        | set(month_data.get("manualEntryItemIds") or {})
    )
    candidates = {}
    for label in labels:
        item_id = _budget_identity_for_label(month_data.get("manualEntryItemIds"), label, by_name)
        target = (by_id.get(item_id) or {}).get("name") or label
        candidates.setdefault(target, []).append(
            {
                "label": label,
                "item_id": item_id,
                "has_value": label in (month_data.get("manualEntries") or {}),
                "value": (month_data.get("manualEntries") or {}).get(label),
                "meta": (month_data.get("manualEntryMeta") or {}).get(label) or {},
            }
        )
    month_data["manualEntries"] = {}
    month_data["manualEntryMeta"] = {}
    month_data["manualEntryItemIds"] = {}
    for target, records in candidates.items():

        def lifecycle_timestamp(record):
            has_updated_at = "updatedAt" in record["meta"]
            has_deleted_at = "deletedAt" in record["meta"]
            if record["has_value"] and has_updated_at and not has_deleted_at:
                return _budget_timestamp_value(record["meta"]["updatedAt"])
            if not record["has_value"] and has_deleted_at and not has_updated_at:
                return _budget_timestamp_value(record["meta"]["deletedAt"])
            return 0

        chosen = next((record for record in records if record["label"] == target), records[0])
        for record in records:
            record_ts = lifecycle_timestamp(record)
            chosen_ts = lifecycle_timestamp(chosen)
            if record_ts > chosen_ts or (
                record_ts == chosen_ts
                and chosen["label"] != target
                and record["label"] != target
                and _budget_incoming_wins(tie_candidate(chosen), tie_candidate(record))
            ):
                chosen = record
        if chosen["has_value"] and not chosen["meta"].get("deletedAt"):
            month_data["manualEntries"][target] = chosen["value"]
        if chosen["meta"]:
            month_data["manualEntryMeta"][target] = config_store._json_clone(chosen["meta"])
        live_identity = next((record["item_id"] for record in records if record["item_id"] in by_id), None)
        month_data["manualEntryItemIds"][target] = live_identity if live_identity is not None else chosen["item_id"]


def _reconcile_budget_financial_identities(value, *, apply_deletions=True):
    result = config_store._json_clone(value)
    if not isinstance(result, dict):
        return result
    _migrate_budget_financial_identity(result)
    if apply_deletions:
        apply_budget_deletion_barriers(
            result,
            clock=_budget_timestamp_value,
            tie_key=_budget_merge_tie_key,
            definition_id=_budget_deletion_definition_resolver(result),
        )
    for year_data in (result.get("years") or {}).values():
        if not isinstance(year_data, dict):
            continue
        by_name, by_id = _budget_item_maps(year_data)
        if year_data.get("type") == "static":
            _reconcile_budget_static_identities(year_data, by_name, by_id)
            continue
        for month_data in (year_data.get("months") or {}).values():
            if not isinstance(month_data, dict):
                continue
            _reconcile_budget_manual_identities(month_data, by_name, by_id)
            for tx in month_data.get("transactions") or []:
                if not isinstance(tx, dict):
                    continue
                item = by_id.get(tx.get("tagItemId"))
                if item:
                    tx["tag"] = item["name"]
    return result


def _flatten_budget_schema(groups):
    records = []
    for group in groups or []:
        if not isinstance(group, dict) or not group.get("id"):
            continue
        group_fields = {key: config_store._json_clone(value) for key, value in group.items() if key != "categories"}
        records.append({**group_fields, "kind": "group", "parentId": None})
        for category in group.get("categories") or []:
            if not isinstance(category, dict) or not category.get("id"):
                continue
            category_fields = {
                key: config_store._json_clone(value) for key, value in category.items() if key != "items"
            }
            records.append({**category_fields, "kind": "category", "parentId": group["id"]})
            for item in category.get("items") or []:
                if isinstance(item, dict) and item.get("id"):
                    records.append({**config_store._json_clone(item), "kind": "item", "parentId": category["id"]})
    return records


def _merge_budget_schema(
    current_year, incoming_year, year, current_schema_ts, incoming_schema_ts, *, include_row_deletions=False
):
    current = _normalize_budget_schema_year(current_year, year)
    incoming = _normalize_budget_schema_year(incoming_year, year)
    current_records = {record["id"]: record for record in _flatten_budget_schema(current.get("groups"))}
    incoming_records = {record["id"]: record for record in _flatten_budget_schema(incoming.get("groups"))}
    tombstones = {}
    barriers = merge_budget_row_deletions(
        current.get("rowDeletionTombstones"),
        incoming.get("rowDeletionTombstones"),
        clock=_budget_timestamp_value,
        tie_key=_budget_merge_tie_key,
    )
    barriers = expand_budget_row_deletions(
        current, barriers, clock=_budget_timestamp_value, tie_key=_budget_merge_tie_key
    )
    barriers = expand_budget_row_deletions(
        incoming, barriers, clock=_budget_timestamp_value, tie_key=_budget_merge_tie_key
    )
    for source in (current.get("schemaTombstones") or {}, incoming.get("schemaTombstones") or {}):
        for node_id, ts in source.items():
            tombstones[node_id] = _budget_latest_timestamp(tombstones.get(node_id), ts)

    chosen = {}
    for node_id in set(current_records) | set(incoming_records):
        if node_id in barriers:
            continue
        current_record = current_records.get(node_id)
        incoming_record = incoming_records.get(node_id)
        current_ts = _budget_timestamp_value(current_record.get("updatedAt")) if current_record else 0
        incoming_ts = _budget_timestamp_value(incoming_record.get("updatedAt")) if incoming_record else 0
        if current_record is None:
            record = incoming_record
        elif incoming_record is None:
            record = current_record
        else:
            record = (
                incoming_record
                if _budget_incoming_wins(current_record, incoming_record, current_ts, incoming_ts)
                else current_record
            )
        write_ts = max(current_ts, incoming_ts)
        if tombstones.get(node_id) and _budget_timestamp_value(tombstones[node_id]) >= write_ts:
            continue
        chosen[node_id] = config_store._json_clone(record)

    def order_key(node):
        return (
            float(node.get("order") or 0),
            _budget_merge_tie_key(str(node.get("id") or "")),
        )

    groups = []
    for record in sorted(
        (node for node in chosen.values() if node.get("kind") == "group" and node.get("parentId") is None),
        key=order_key,
    ):
        group = {key: value for key, value in record.items() if key not in {"kind", "parentId"}}
        group["categories"] = []
        groups.append(group)
    groups_by_id = {group["id"]: group for group in groups}
    for record in sorted((node for node in chosen.values() if node.get("kind") == "category"), key=order_key):
        parent = groups_by_id.get(record.get("parentId"))
        if not parent:
            continue
        category = {key: value for key, value in record.items() if key not in {"kind", "parentId"}}
        category["items"] = []
        parent["categories"].append(category)
    categories_by_id = {category["id"]: category for group in groups for category in group.get("categories") or []}
    for record in sorted((node for node in chosen.values() if node.get("kind") == "item"), key=order_key):
        parent = categories_by_id.get(record.get("parentId"))
        if not parent:
            continue
        parent["items"].append({key: value for key, value in record.items() if key not in {"kind", "parentId"}})
    return (groups, tombstones, barriers) if include_row_deletions else (groups, tombstones)


def _merge_budget_static_values(current_year, incoming_year, merged_groups):
    values = {}
    meta = {}
    identities = {}
    live_item_ids_by_name = {
        item.get("name"): item.get("id")
        for group in merged_groups or []
        for category in group.get("categories") or []
        for item in category.get("items") or []
    }
    merged_item_types_by_id = {
        item.get("id"): group.get("type")
        for group in merged_groups or []
        for category in group.get("categories") or []
        for item in category.get("items") or []
    }

    def item_types_by_id(year_data):
        return {
            item.get("id"): group.get("type")
            for group in (year_data.get("groups") or [])
            for category in group.get("categories") or []
            for item in category.get("items") or []
        }

    current_item_types_by_id = item_types_by_id(current_year)
    incoming_item_types_by_id = item_types_by_id(incoming_year)
    names = (
        set(current_year.get("values") or {})
        | set(incoming_year.get("values") or {})
        | set(current_year.get("staticValueMeta") or {})
        | set(incoming_year.get("staticValueMeta") or {})
    )
    for name in names:
        current_has_identity = name in (current_year.get("valueItemIds") or {})
        incoming_has_identity = name in (incoming_year.get("valueItemIds") or {})
        current_identity = (current_year.get("valueItemIds") or {}).get(name)
        incoming_identity = (incoming_year.get("valueItemIds") or {}).get(name)
        allow_current = True
        allow_incoming = True
        chosen_identity = None
        identity_was_chosen = False
        if current_has_identity and incoming_has_identity and current_identity != incoming_identity:
            live_identity = live_item_ids_by_name.get(name)
            if live_identity == current_identity and live_identity != incoming_identity:
                allow_incoming = False
                chosen_identity = current_identity
            elif live_identity == incoming_identity and live_identity != current_identity:
                allow_current = False
                chosen_identity = incoming_identity
            else:
                current_latest = max(
                    [
                        _budget_timestamp_value(stamp)
                        for stamp in current_year.get("staticValueMeta", {}).get(name) or []
                    ]
                    or [0.0]
                )
                incoming_latest = max(
                    [
                        _budget_timestamp_value(stamp)
                        for stamp in incoming_year.get("staticValueMeta", {}).get(name) or []
                    ]
                    or [0.0]
                )
                choose_incoming = incoming_latest > current_latest or (
                    incoming_latest == current_latest
                    and _budget_merge_tie_key(str(incoming_identity or ""))
                    > _budget_merge_tie_key(str(current_identity or ""))
                )
                allow_current = not choose_incoming
                allow_incoming = choose_incoming
                chosen_identity = incoming_identity if choose_incoming else current_identity
            identity_was_chosen = True
        values[name] = [0] * 12
        meta[name] = [None] * 12
        for month in range(12):
            current_values = current_year.get("values", {}).get(name)
            incoming_values = incoming_year.get("values", {}).get(name)
            current_stamps = current_year.get("staticValueMeta", {}).get(name) or []
            incoming_stamps = incoming_year.get("staticValueMeta", {}).get(name) or []
            current_stamp = current_stamps[month] if month < len(current_stamps) else None
            incoming_stamp = incoming_stamps[month] if month < len(incoming_stamps) else None
            current_ts = _budget_timestamp_value(current_stamp)
            incoming_ts = _budget_timestamp_value(incoming_stamp)
            current_candidate = {
                "hasValue": isinstance(current_values, list),
                "value": current_values[month]
                if isinstance(current_values, list) and month < len(current_values)
                else 0,
                "itemId": current_identity,
            }
            incoming_candidate = {
                "hasValue": isinstance(incoming_values, list),
                "value": incoming_values[month]
                if isinstance(incoming_values, list) and month < len(incoming_values)
                else 0,
                "itemId": incoming_identity,
            }
            use_incoming = allow_incoming and (
                not allow_current
                or _budget_incoming_wins(current_candidate, incoming_candidate, current_ts, incoming_ts)
            )
            source = incoming_values if use_incoming else current_values
            selected_value = source[month] if isinstance(source, list) and month < len(source) else 0
            selected_identity = incoming_identity if use_incoming else current_identity
            selected_type = (incoming_item_types_by_id if use_incoming else current_item_types_by_id).get(
                selected_identity
            )
            live_type = merged_item_types_by_id.get(selected_identity)
            values[name][month] = (
                abs(selected_value) * (1 if live_type == "income" else -1)
                if isinstance(selected_value, (int, float))
                and not isinstance(selected_value, bool)
                and math.isfinite(selected_value)
                and selected_value != 0
                and selected_type
                and live_type
                and selected_type != live_type
                and not (selected_type == "savings" and live_type == "expense")
                else selected_value
            )
            meta[name][month] = incoming_stamp if use_incoming else current_stamp
        if current_has_identity or incoming_has_identity:
            identities[name] = (
                chosen_identity
                if identity_was_chosen
                else incoming_identity
                if incoming_has_identity
                else current_identity
            )
    return values, meta, identities


def _budget_year_schema_ts(meta, year):
    return _budget_timestamp_value(_budget_year_meta((meta.get("years") or {}).get(year)).get("__year"))


def _budget_month_ts(meta, year, month):
    year_meta = _budget_year_meta((meta.get("years") or {}).get(year))
    return _budget_timestamp_value((year_meta.get("months") or {}).get(month)) or _budget_timestamp_value(
        year_meta.get("__year")
    )


def _budget_year_semantic_latest_ts(config, year):
    latest = 0.0

    def include(timestamp):
        nonlocal latest
        latest = max(latest, _budget_timestamp_value(timestamp))

    entry = ((config.get("_mergeMeta") or {}).get("years") or {}).get(str(year))
    if isinstance(entry, dict):
        include(entry.get("__year"))
        for timestamp in (entry.get("months") or {}).values():
            include(timestamp)
    else:
        include(entry)

    year_data = (config.get("years") or {}).get(str(year))
    if not isinstance(year_data, dict):
        return latest
    for timestamp in (year_data.get("schemaTombstones") or {}).values():
        include(timestamp)
    for deletion in (year_data.get("rowDeletionTombstones") or {}).values():
        include(deletion.get("deletedAt"))
    for records in (
        (year_data.get("deletionRelations") or {}).get("rows", []),
        (year_data.get("deletionRelations") or {}).get("transactions", []),
    ):
        for observation in records:
            include(observation.get("updatedAt"))
    for group in year_data.get("groups") or []:
        if not isinstance(group, dict):
            continue
        include(group.get("updatedAt"))
        for category in group.get("categories") or []:
            if not isinstance(category, dict):
                continue
            include(category.get("updatedAt"))
            for item in category.get("items") or []:
                if isinstance(item, dict):
                    include(item.get("updatedAt"))
    for stamps in (year_data.get("staticValueMeta") or {}).values():
        if isinstance(stamps, list):
            for timestamp in stamps:
                include(timestamp)
    for month_data in (year_data.get("months") or {}).values():
        if not isinstance(month_data, dict):
            continue
        include(month_data.get("clearedAt"))
        for tx in month_data.get("transactions") or []:
            if not isinstance(tx, dict):
                continue
            if isinstance(tx.get("householdShareIntent"), dict):
                include(tx["householdShareIntent"].get("updatedAt"))
            for field in ("updatedAt", "updated_at", "last_modified_at", "created"):
                include(tx.get(field))
        for metadata in (month_data.get("manualEntryMeta") or {}).values():
            if isinstance(metadata, dict):
                include(metadata.get("updatedAt"))
                include(metadata.get("deletedAt"))
        for batch in month_data.get("imports") or []:
            if isinstance(batch, dict):
                include(batch.get("importedAt"))
                include(batch.get("lastReviewedAt"))
        for field in ("importBatchTombstones", "transactionTombstones"):
            for timestamp in (month_data.get(field) or {}).values():
                include(timestamp)
    return latest


def _budget_year_incarnation(year_data):
    incarnation_id = year_data.get("incarnationId") if isinstance(year_data, dict) else None
    created_at = year_data.get("incarnationCreatedAt") if isinstance(year_data, dict) else None
    if isinstance(incarnation_id, str) and incarnation_id.strip() and _budget_valid_timestamp(created_at):
        return {"id": incarnation_id.strip(), "createdAt": created_at, "explicit": True}
    return {"id": "legacy", "createdAt": None, "explicit": False}


def _compare_budget_year_incarnations(current_year, incoming_year):
    current = _budget_year_incarnation(current_year)
    incoming = _budget_year_incarnation(incoming_year)
    if current["id"] == incoming["id"] and current["explicit"] == incoming["explicit"]:
        return 0
    if current["explicit"] != incoming["explicit"]:
        return 1 if current["explicit"] else -1
    current_key = (_budget_timestamp_value(current["createdAt"]), _budget_merge_tie_key(current["id"]))
    incoming_key = (_budget_timestamp_value(incoming["createdAt"]), _budget_merge_tie_key(incoming["id"]))
    return 1 if current_key > incoming_key else -1


def _compare_budget_config_replacements(current, incoming):
    def identity(value):
        return {
            "incarnationId": value.get("replacementId"),
            "incarnationCreatedAt": value.get("replacementCreatedAt"),
        }

    return _compare_budget_year_incarnations(identity(current), identity(incoming))


def _merge_budget_year_meta(current=None, incoming=None, incarnation_choices=None):
    current = current or {}
    incoming = incoming or {}
    incarnation_choices = incarnation_choices or {}
    result = {}
    for year in set(current) | set(incoming):
        current_meta = _budget_year_meta(current.get(year))
        incoming_meta = _budget_year_meta(incoming.get(year))
        if incarnation_choices.get(year) == "current":
            result[year] = config_store._json_clone(current_meta)
            continue
        if incarnation_choices.get(year) == "incoming":
            result[year] = config_store._json_clone(incoming_meta)
            continue
        merged = {"months": _merge_budget_timestamp_map(current_meta.get("months"), incoming_meta.get("months"))}
        schema_ts = _budget_latest_timestamp(current_meta.get("__year"), incoming_meta.get("__year"))
        if schema_ts:
            merged["__year"] = schema_ts
        result[year] = merged
    return result


def _budget_fx_entry_ts(entry) -> float:
    if not isinstance(entry, dict):
        return 0.0
    return _budget_timestamp_value(entry.get("updatedAt") or entry.get("fetchedAt") or entry.get("date"))


def _merge_budget_fx_rates_by_date(current=None, incoming=None):
    current = current or {}
    incoming = incoming or {}
    result = {}
    for pair in set(current) | set(incoming):
        current_dates = current.get(pair) or {}
        incoming_dates = incoming.get(pair) or {}
        if not isinstance(current_dates, dict):
            current_dates = {}
        if not isinstance(incoming_dates, dict):
            incoming_dates = {}
        merged_dates = {}
        for date_key in set(current_dates) | set(incoming_dates):
            current_entry = current_dates.get(date_key)
            incoming_entry = incoming_dates.get(date_key)
            if current_entry is None:
                merged_dates[date_key] = config_store._json_clone(incoming_entry)
            elif incoming_entry is None:
                merged_dates[date_key] = config_store._json_clone(current_entry)
            else:
                merged_dates[date_key] = config_store._json_clone(
                    incoming_entry
                    if _budget_incoming_wins(
                        current_entry,
                        incoming_entry,
                        _budget_fx_entry_ts(current_entry),
                        _budget_fx_entry_ts(incoming_entry),
                    )
                    else current_entry
                )
        if merged_dates:
            result[pair] = merged_dates
    return result


def _budget_import_rule_ts(rule) -> float:
    if not isinstance(rule, dict):
        return 0.0
    return _budget_timestamp_value(rule.get("updatedAt") or rule.get("createdAt"))


def _budget_import_rule_key(rule) -> str | None:
    if not isinstance(rule, dict):
        return None
    action = str(rule.get("action") or rule.get("type") or "").strip()
    if not action:
        return None
    match = rule.get("match") or {}
    if not isinstance(match, dict):
        return None
    merchant = str(match.get("merchant") or "").strip()
    if not merchant:
        return None
    return "\x1f".join(
        [
            action,
            str(match.get("bank") or "").strip(),
            merchant,
            str(match.get("currency") or "").strip().upper(),
            str(match.get("direction") or "").strip(),
        ]
    )


def _merge_budget_import_rules(current=None, incoming=None):
    result = {}
    for source in (current or [], incoming or []):
        if not isinstance(source, list):
            continue
        for rule in source:
            key = _budget_import_rule_key(rule)
            if not key:
                continue
            existing = result.get(key)
            if not existing or _budget_incoming_wins(
                existing,
                rule,
                _budget_import_rule_ts(existing),
                _budget_import_rule_ts(rule),
            ):
                result[key] = config_store._json_clone(rule)
    return list(result.values())


def _reconcile_budget_applied_hashes(cfg):
    if not isinstance(cfg, dict):
        return []

    live_hashes = set()
    for year_data in (cfg.get("years") or {}).values():
        if not isinstance(year_data, dict):
            continue
        for month_data in (year_data.get("months") or {}).values():
            if not isinstance(month_data, dict):
                continue
            for batch in month_data.get("imports") or []:
                if isinstance(batch, dict) and batch.get("hash"):
                    live_hashes.add(batch["hash"])

    result = []
    seen = set()
    imports = cfg.get("imports") or {}
    for hash_value in imports.get("appliedHashes") or []:
        if not hash_value or hash_value in seen or hash_value not in live_hashes:
            continue
        seen.add(hash_value)
        result.append(hash_value)
    return result


def _merge_import_batch_tombstones(current=None, incoming=None):
    result = dict(current or {})
    for batch_id, ts in (incoming or {}).items():
        result[batch_id] = _budget_latest_timestamp(result.get(batch_id), ts)
    return result


def _budget_tx_ts(tx):
    if not isinstance(tx, dict):
        return 0.0
    return _budget_timestamp_value(
        tx.get("updatedAt") or tx.get("updated_at") or tx.get("last_modified_at") or tx.get("created")
    )


def _merge_budget_transactions(
    current_items,
    incoming_items,
    current_month_ts,
    incoming_month_ts,
    tombstones,
):
    candidates = {}
    for tx in current_items or []:
        if isinstance(tx, dict) and tx.get("id"):
            candidates[tx["id"]] = (config_store._json_clone(tx), _budget_tx_ts(tx))
    for tx in incoming_items or []:
        if not isinstance(tx, dict) or not tx.get("id"):
            continue
        timestamp = _budget_tx_ts(tx)
        existing = candidates.get(tx["id"])
        if not existing or _budget_incoming_wins(
            _retain_budget_import_source(existing[0], tx),
            _retain_budget_import_source(tx, existing[0]),
            existing[1],
            timestamp,
        ):
            candidates[tx["id"]] = (_retain_budget_import_source(tx, existing[0] if existing else None), timestamp)
        else:
            candidates[tx["id"]] = (_retain_budget_import_source(existing[0], tx), existing[1])

    moves = {
        tx.get("id"): {
            "importBatchId": None,
            "sourceImportBatchId": tx.get("sourceImportBatchId"),
            "movedFromPeriod": tx["movedFromPeriod"],
        }
        for tx in [*(current_items or []), *(incoming_items or [])]
        if isinstance(tx, dict) and tx.get("movedFromPeriod")
    }
    live_tombstones = dict(tombstones or {})
    transactions = []
    for tx, timestamp in candidates.values():
        tombstone_ts = _budget_timestamp_value(live_tombstones.get(tx["id"]))
        if tombstone_ts and timestamp <= tombstone_ts:
            continue
        if tombstone_ts:
            live_tombstones.pop(tx["id"], None)
        if not tx.get("movedFromPeriod"):
            tx.update(moves.get(tx["id"], {}))
        transactions.append(tx)
    return transactions, live_tombstones


def _retain_budget_import_source(winner: dict, other: dict | None) -> dict:
    result = config_store._json_clone(winner)
    evidence = {}
    for tx in (winner, other):
        if not tx:
            continue
        candidates = list(tx.get("importSourceEvidence", []))
        candidate = {}
        if tx.get("importSource"):
            candidate["source"] = tx["importSource"]
        if tx.get("importFingerprint"):
            candidate["fingerprint"] = tx["importFingerprint"]
        if candidate:
            candidates.append(candidate)
        for entry in candidates:
            evidence[_budget_merge_tie_key(entry)] = entry
    if len(evidence) > 256:
        raise BudgetConfigValidationError("budget import source evidence exceeds its bound")
    if evidence:
        ordered = [evidence[key] for key in sorted(evidence)]
        result["importSourceEvidence"] = config_store._json_clone(ordered)
        sources = {_budget_merge_tie_key(entry["source"]): entry["source"] for entry in ordered if "source" in entry}
        source = sources[min(sources)] if sources else None
        projected = next(
            (entry for entry in ordered if source is not None and entry.get("source") == source), ordered[0]
        )
        if source is not None:
            result["importSource"] = config_store._json_clone(source)
        if "fingerprint" in projected:
            result["importFingerprint"] = projected["fingerprint"]
        else:
            result.pop("importFingerprint", None)
    intents = []
    for tx in (winner, other):
        if not tx:
            continue
        if tx.get("householdShareIntent"):
            intent = config_store._json_clone(tx["householdShareIntent"])
        elif "householdShare" in tx:
            intent = {
                "value": tx["householdShare"],
                "updatedAt": tx.get("updatedAt")
                or tx.get("updated_at")
                or tx.get("last_modified_at")
                or tx.get("created")
                or "1970-01-01T00:00:00.001Z",
            }
        else:
            continue
        if intent["value"] is not None and tx.get("importSource"):
            sources = [entry["source"] for entry in tx.get("importSourceEvidence", []) if "source" in entry] + [
                tx["importSource"]
            ]
            if ("baseAmount" not in intent["value"] and len({source["amount"] for source in sources}) > 1) or (
                "currency" not in intent and len({source["currency"] for source in sources}) > 1
            ):
                raise BudgetConfigValidationError("budget household share basis is ambiguous")
            intent["value"] = {
                **intent["value"],
                "baseAmount": intent["value"].get("baseAmount", tx["importSource"]["amount"]),
            }
            intent["currency"] = intent.get("currency", tx["importSource"]["currency"])
        intents.append(intent)
    if intents:
        intent = max(
            intents,
            key=lambda item: (
                _budget_timestamp_value(item["updatedAt"]),
                json.dumps(
                    [
                        None
                        if item["value"] is None
                        else {
                            "denominator": int(item["value"]["denominator"]),
                            "numerator": int(item["value"]["numerator"]),
                        },
                        item["updatedAt"],
                        item.get("currency"),
                    ],
                    separators=(",", ":"),
                ),
                isinstance(item["value"], dict) and "baseAmount" in item["value"],
                item["value"].get("baseAmount", 0) if isinstance(item["value"], dict) else 0,
            ),
        )
        result["householdShareIntent"] = config_store._json_clone(intent)
        result["householdShare"] = _active_budget_household_share(result, intent)
    return result


def _active_budget_household_share(tx: dict, intent: dict) -> dict | None:
    source = tx.get("importSource")
    value = intent["value"]
    currency = intent.get("currency", source["currency"] if source else None)
    if not value or not source or tx.get("currency") != currency:
        return None
    amount = _budget_household_share_amount(value.get("baseAmount", source["amount"]), currency, value)
    return config_store._json_clone(value) if amount == tx.get("amount") else None


def _budget_import_ts(batch):
    if not isinstance(batch, dict):
        return 0.0
    return _budget_timestamp_value(batch.get("lastReviewedAt") or batch.get("importedAt"))


def _merge_budget_items_by_id(current_items, incoming_items, current_month_ts, incoming_month_ts, item_ts):
    result = {}
    for item in current_items or []:
        if isinstance(item, dict) and item.get("id"):
            result[item["id"]] = config_store._json_clone(item)
    for item in incoming_items or []:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        existing = result.get(item["id"])
        if not existing:
            result[item["id"]] = config_store._json_clone(item)
            continue
        current_ts = item_ts(existing) or current_month_ts
        incoming_ts = item_ts(item) or incoming_month_ts
        result[item["id"]] = config_store._json_clone(
            item if _budget_incoming_wins(existing, item, current_ts, incoming_ts) else existing
        )
    return list(result.values())


def _budget_entry_survives_clear(entry, clear_ts, field):
    if not clear_ts:
        return True
    if not isinstance(entry, dict):
        return False
    return _budget_timestamp_value(entry.get(field)) > clear_ts


def _merge_budget_manual_entries(
    current_month,
    incoming_month,
    current_month_ts,
    incoming_month_ts,
    cleared_at,
):
    clear_ts = _budget_timestamp_value(cleared_at)
    values = {}
    meta = {}
    identities = {}
    current_values = current_month.get("manualEntries") or {}
    incoming_values = incoming_month.get("manualEntries") or {}
    current_meta_map = current_month.get("manualEntryMeta") or {}
    incoming_meta_map = incoming_month.get("manualEntryMeta") or {}
    keys = set(current_values) | set(incoming_values) | set(current_meta_map) | set(incoming_meta_map)
    for key in keys:
        current_meta = current_meta_map.get(key) or {}
        incoming_meta = incoming_meta_map.get(key) or {}
        current_has = key in current_values
        incoming_has = key in incoming_values
        current_present = current_has or key in current_meta_map
        incoming_present = incoming_has or key in incoming_meta_map
        current_ts = _budget_timestamp_value(current_meta.get("updatedAt") or current_meta.get("deletedAt"))
        incoming_ts = _budget_timestamp_value(incoming_meta.get("updatedAt") or incoming_meta.get("deletedAt"))
        current_candidate = {
            "present": current_present,
            "deleted": bool(current_meta.get("deletedAt")),
            "hasValue": current_has,
            "value": current_values.get(key),
            "meta": current_meta,
            "itemId": (current_month.get("manualEntryItemIds") or {}).get(key),
        }
        incoming_candidate = {
            "present": incoming_present,
            "deleted": bool(incoming_meta.get("deletedAt")),
            "hasValue": incoming_has,
            "value": incoming_values.get(key),
            "meta": incoming_meta,
            "itemId": (incoming_month.get("manualEntryItemIds") or {}).get(key),
        }
        use_incoming = not current_present or (
            incoming_present and _budget_incoming_wins(current_candidate, incoming_candidate, current_ts, incoming_ts)
        )
        chosen_meta = incoming_meta if use_incoming else current_meta
        chosen_values = incoming_values if use_incoming else current_values
        chosen_ts = max(current_ts, incoming_ts)
        if chosen_meta:
            meta[key] = config_store._json_clone(chosen_meta)
        chosen_identities = (
            incoming_month.get("manualEntryItemIds") if use_incoming else current_month.get("manualEntryItemIds")
        )
        other_identities = (
            current_month.get("manualEntryItemIds") if use_incoming else incoming_month.get("manualEntryItemIds")
        )
        if key in (chosen_identities or {}):
            identities[key] = chosen_identities[key]
        elif key in (other_identities or {}):
            identities[key] = other_identities[key]
        if clear_ts and chosen_ts <= clear_ts:
            identities.setdefault(key, None)
            meta[key] = {"deletedAt": cleared_at}
            continue
        if chosen_meta.get("deletedAt"):
            continue
        if key in chosen_values:
            values[key] = chosen_values[key]
    return values, meta, identities


def _merge_budget_month(current_month, incoming_month, current_month_ts, incoming_month_ts):
    if not current_month:
        return config_store._json_clone(incoming_month)
    if not incoming_month:
        return config_store._json_clone(current_month)

    base = (
        incoming_month
        if _budget_incoming_wins(current_month, incoming_month, current_month_ts, incoming_month_ts)
        else current_month
    )
    merged = config_store._json_clone(base) or {}
    tombstones = _merge_import_batch_tombstones(
        current_month.get("importBatchTombstones"), incoming_month.get("importBatchTombstones")
    )
    transaction_tombstones = _merge_import_batch_tombstones(
        current_month.get("transactionTombstones"), incoming_month.get("transactionTombstones")
    )
    cleared_at = _budget_latest_timestamp(current_month.get("clearedAt"), incoming_month.get("clearedAt"))
    clear_ts = _budget_timestamp_value(cleared_at)
    deleted_batch_ids = set(tombstones)
    transactions, transaction_tombstones = _merge_budget_transactions(
        current_month.get("transactions"),
        incoming_month.get("transactions"),
        current_month_ts,
        incoming_month_ts,
        transaction_tombstones,
    )

    merged["importBatchTombstones"] = tombstones
    merged["transactionTombstones"] = transaction_tombstones
    if cleared_at:
        merged["clearedAt"] = cleared_at
    merged["imports"] = [
        batch
        for batch in _merge_budget_items_by_id(
            current_month.get("imports"),
            incoming_month.get("imports"),
            current_month_ts,
            incoming_month_ts,
            _budget_import_ts,
        )
        if not tombstones.get(batch.get("id")) and _budget_entry_survives_clear(batch, clear_ts, "importedAt")
    ]
    merged["transactions"] = [
        tx
        for tx in transactions
        if (not tx.get("importBatchId") or tx.get("importBatchId") not in deleted_batch_ids)
        and (tx.get("movedFromPeriod") or _budget_entry_survives_clear(tx, clear_ts, "created"))
    ]
    manual_entries, manual_meta, manual_identities = _merge_budget_manual_entries(
        current_month,
        incoming_month,
        current_month_ts,
        incoming_month_ts,
        cleared_at,
    )
    merged["manualEntries"] = manual_entries
    merged["manualEntryMeta"] = manual_meta
    merged["manualEntryItemIds"] = manual_identities
    return merged


def _merge_budget_year(current_year, incoming_year, current_meta, incoming_meta, year):
    if not current_year:
        return config_store._json_clone(incoming_year)
    if not incoming_year:
        return config_store._json_clone(current_year)
    incarnation_order = _compare_budget_year_incarnations(current_year, incoming_year)
    if incarnation_order > 0:
        return config_store._json_clone(current_year)
    if incarnation_order < 0:
        return config_store._json_clone(incoming_year)
    current_schema_ts = _budget_year_schema_ts(current_meta, year)
    incoming_schema_ts = _budget_year_schema_ts(incoming_meta, year)
    schema_source = (
        incoming_year
        if _budget_incoming_wins(current_year, incoming_year, current_schema_ts, incoming_schema_ts)
        else current_year
    )
    result = _budget_year_schema(schema_source) or {}
    groups, schema_tombstones, row_deletions = _merge_budget_schema(
        current_year,
        incoming_year,
        year,
        current_schema_ts,
        incoming_schema_ts,
        include_row_deletions=True,
    )
    result["groups"] = groups
    result["schemaTombstones"] = schema_tombstones
    if row_deletions:
        result["rowDeletionTombstones"] = row_deletions
    if current_year.get("type") != incoming_year.get("type"):
        selected_barriers = schema_source.get("rowDeletionTombstones") or {}
        for identity, barrier in row_deletions.items():
            if barrier["kind"] == "item":
                barrier["transactionIds"] = (
                    config_store._json_clone(selected_barriers.get(identity, {}).get("transactionIds", []))
                    if result.get("type") == "dynamic"
                    else []
                )
        if result.get("type") == "dynamic":
            result["months"] = config_store._json_clone(schema_source.get("months") or {})
        elif result.get("type") == "static":
            result["values"] = config_store._json_clone(schema_source.get("values") or {})
            result["staticValueMeta"] = config_store._json_clone(schema_source.get("staticValueMeta") or {})
            result["valueItemIds"] = config_store._json_clone(schema_source.get("valueItemIds") or {})
        return result
    try:
        result = merge_budget_catalog_year_metadata(result, current_year, incoming_year)
    except BudgetCatalogMetadataConflict as exc:
        raise BudgetCatalogMergeConflict("conflicting Budget catalog baselines") from exc
    if current_year.get("type") != "dynamic" or incoming_year.get("type") != "dynamic":
        if current_year.get("type") == "static" and incoming_year.get("type") == "static":
            values, static_meta, value_identities = _merge_budget_static_values(
                current_year,
                incoming_year,
                result["groups"],
            )
            result["values"] = values
            result["staticValueMeta"] = static_meta
            result["valueItemIds"] = value_identities
        return result

    result["months"] = {}
    current_months = current_year.get("months") or {}
    incoming_months = incoming_year.get("months") or {}
    for month in set(current_months) | set(incoming_months):
        if month in current_months and month in incoming_months:
            current_month_ts = _budget_month_ts(current_meta, year, month)
            incoming_month_ts = _budget_month_ts(incoming_meta, year, month)
            result["months"][month] = _merge_budget_month(
                current_months[month], incoming_months[month], current_month_ts, incoming_month_ts
            )
        elif month in incoming_months:
            result["months"][month] = config_store._json_clone(incoming_months[month])
        else:
            result["months"][month] = config_store._json_clone(current_months[month])
    return result


def _budget_period_key(year, month):
    return f"{year}-{int(month):02d}"


def _moved_transaction_tombstone(config: dict, tx: dict) -> str | None:
    year, month = tx["movedFromPeriod"].split("-")
    months = ((config.get("years") or {}).get(year) or {}).get("months") or {}
    source_month = months.get(str(int(month))) or {}
    return (source_month.get("transactionTombstones") or {}).get(tx["id"])


def _with_latest_move(tx: dict, year: str, month: str, sources: list[dict]) -> dict:
    versions = [
        other
        for source in sources
        if year in source["shared_years"]
        for other in ((source["config"]["years"][year].get("months") or {}).get(month) or {}).get("transactions") or []
        if isinstance(other, dict) and other.get("id") == tx["id"] and other.get("movedFromPeriod")
    ]
    latest = max(
        [tx, *versions],
        key=lambda version: max(
            (_budget_timestamp_value(_moved_transaction_tombstone(source["config"], version)) for source in sources),
            default=0,
        ),
    )
    return {**tx, "movedFromPeriod": latest["movedFromPeriod"]}


def _informed_month_clear_deletes(tx: dict, year: str, month: str, sources: list[dict]) -> bool:
    moves = [_budget_timestamp_value(_moved_transaction_tombstone(source["config"], tx)) for source in sources]
    created = _budget_timestamp_value(tx.get("created"))
    for source, move in zip(sources, moves, strict=True):
        if year not in source["shared_years"] or tx["id"] in source["transaction_ids"] or move < max(moves):
            continue
        month_data = (source["config"]["years"][year].get("months") or {}).get(month) or {}
        cleared_at = _budget_timestamp_value(month_data.get("clearedAt"))
        if cleared_at and created <= cleared_at:
            return True
    return False


def _reconcile_budget_transaction_locations(value, *review_sources):
    result = config_store._json_clone(value)
    sources = [
        {
            "config": source,
            "shared_years": {
                year
                for year, data in (source.get("years") or {}).items()
                if isinstance(data, dict)
                and data.get("type") == "dynamic"
                and (result.get("years") or {}).get(year)
                and _compare_budget_year_incarnations(data, result["years"][year]) == 0
            },
            "transaction_ids": {
                tx.get("id")
                for data in (source.get("years") or {}).values()
                if isinstance(data, dict)
                for month in (data.get("months") or {}).values()
                for tx in month.get("transactions") or []
                if isinstance(tx, dict)
            },
        }
        for source in review_sources
        if _compare_budget_config_replacements(result, source) == 0
    ]
    candidates = {}
    tombstones = {}
    evidence = {}
    for source in sources:
        for year, data in (source["config"].get("years") or {}).items():
            if year not in source["shared_years"]:
                continue
            for month in (data.get("months") or {}).values():
                for tx in month.get("transactions") or []:
                    if not isinstance(tx, dict) or not tx.get("id"):
                        continue
                    prior = evidence.get(tx["id"])
                    if prior is None or _budget_incoming_wins(prior, tx, _budget_tx_ts(prior), _budget_tx_ts(tx)):
                        evidence[tx["id"]] = _retain_budget_import_source(tx, prior)
                    else:
                        evidence[tx["id"]] = _retain_budget_import_source(prior, tx)
    for year, year_data in (result.get("years") or {}).items():
        if not isinstance(year_data, dict) or year_data.get("type") != "dynamic":
            continue
        for month, month_data in (year_data.get("months") or {}).items():
            if not isinstance(month_data, dict):
                continue
            period = _budget_period_key(year, month)
            for transaction_id, deleted_at in (month_data.get("transactionTombstones") or {}).items():
                timestamp = _budget_timestamp_value(deleted_at)
                existing = tombstones.get(transaction_id)
                if existing is None or (timestamp, period) > (existing["timestamp"], existing["period"]):
                    tombstones[transaction_id] = {"timestamp": timestamp, "period": period}
            for tx in month_data.get("transactions") or []:
                transaction_id = tx.get("id") if isinstance(tx, dict) else None
                if not isinstance(transaction_id, str) or not transaction_id.strip():
                    continue
                if tx.get("movedFromPeriod"):
                    tx = _with_latest_move(tx, year, month, sources)
                    if _informed_month_clear_deletes(tx, year, month, sources):
                        continue
                candidate = {
                    "tx": _retain_budget_import_source(tx, evidence.get(transaction_id)),
                    "timestamp": _budget_tx_ts(tx),
                    "period": period,
                }
                existing = candidates.get(transaction_id)
                if existing is None or (candidate["timestamp"], candidate["period"]) > (
                    existing["timestamp"],
                    existing["period"],
                ):
                    candidate["tx"] = _retain_budget_import_source(
                        candidate["tx"], existing["tx"] if existing else None
                    )
                    candidates[transaction_id] = candidate
                else:
                    existing["tx"] = _retain_budget_import_source(existing["tx"], candidate["tx"])

    surviving_periods = {}
    for transaction_id, candidate in candidates.items():
        tombstone = tombstones.get(transaction_id)
        is_move_source = (
            tombstone is not None
            and tombstone["timestamp"] == candidate["timestamp"]
            and candidate["tx"].get("movedFromPeriod") == tombstone["period"]
        )
        if tombstone is None or tombstone["timestamp"] < candidate["timestamp"] or is_move_source:
            surviving_periods[transaction_id] = candidate["period"]

    for year, year_data in (result.get("years") or {}).items():
        if not isinstance(year_data, dict) or year_data.get("type") != "dynamic":
            continue
        for month, month_data in (year_data.get("months") or {}).items():
            if not isinstance(month_data, dict):
                continue
            period = _budget_period_key(year, month)
            month_data["transactions"] = [
                candidates[tx["id"]]["tx"] if isinstance(tx, dict) and tx.get("id") in candidates else tx
                for tx in month_data.get("transactions") or []
                if not isinstance(tx, dict) or not tx.get("id") or surviving_periods.get(tx["id"]) == period
            ]

    for transaction_id in surviving_periods:
        tx = candidates[transaction_id]["tx"]
        if not tx.get("movedFromPeriod"):
            continue
        year, month = tx["movedFromPeriod"].split("-")
        source_month = (((result.get("years") or {}).get(year) or {}).get("months") or {}).get(str(int(month)))
        if not source_month:
            continue
        for source in sources:
            if year not in source["shared_years"]:
                continue
            deleted_at = _moved_transaction_tombstone(source["config"], tx)
            kept = (source_month.get("transactionTombstones") or {}).get(transaction_id)
            if _budget_timestamp_value(deleted_at) > _budget_timestamp_value(kept):
                source_month.setdefault("transactionTombstones", {})[transaction_id] = deleted_at
    return result


def _budget_has_implicit_base_amounts(value):
    for year_data in (value.get("years") or {}).values():
        if not isinstance(year_data, dict):
            continue
        if year_data.get("type") == "static":
            if any(
                isinstance(number, (int, float))
                and not isinstance(number, bool)
                and math.isfinite(number)
                and number != 0
                for series in (year_data.get("values") or {}).values()
                if isinstance(series, list)
                for number in series
            ):
                return True
            continue
        for month_data in (year_data.get("months") or {}).values():
            if not isinstance(month_data, dict):
                continue
            if any(
                isinstance(number, (int, float))
                and not isinstance(number, bool)
                and math.isfinite(number)
                and number != 0
                for number in (month_data.get("manualEntries") or {}).values()
            ):
                return True
    return False


def _merge_budget_configs(current, incoming):
    current_meta_blob = config_store._config_blob_meta(current)
    incoming_meta_blob = config_store._config_blob_meta(incoming)
    take_incoming_blob = config_store._should_take_incoming(current_meta_blob, incoming_meta_blob)
    current = config_store._strip_config_meta(current)
    incoming = config_store._strip_config_meta(incoming)
    if not isinstance(current, dict) or not isinstance(incoming, dict):
        return config_store._with_config_meta(
            incoming if take_incoming_blob else current, incoming_meta_blob if take_incoming_blob else current_meta_blob
        )
    if current.get("baseCurrency", "EUR") != incoming.get("baseCurrency", "EUR") and (
        _budget_has_implicit_base_amounts(current) or _budget_has_implicit_base_amounts(incoming)
    ):
        raise BudgetConfigMergeConflict("populated implicit-base amounts cannot cross base currencies")

    replacement_order = _compare_budget_config_replacements(current, incoming)
    if replacement_order:
        winner = current if replacement_order > 0 else incoming
        return config_store._with_config_meta(config_store._json_clone(winner), incoming_meta_blob)

    deletion_events = merge_budget_deletion_events(
        current.get("deletionEvents"), incoming.get("deletionEvents"), tie_key=_budget_merge_tie_key
    )

    current_meta = current.get("_mergeMeta") or {}
    incoming_meta = incoming.get("_mergeMeta") or {}
    tombstones = {}
    for source in (current.get("yearTombstones") or {}, incoming.get("yearTombstones") or {}):
        for year, ts in source.items():
            tombstones[year] = _budget_latest_timestamp(tombstones.get(year), ts)

    skipped = {
        "availableTagIds",
        "availableTags",
        "years",
        "yearTombstones",
        "imports",
        "importRules",
        "catalogLibrary",
        "deletionEvents",
        "_mergeMeta",
        "_meta",
    }
    merged = config_store._json_clone(current)
    if deletion_events:
        merged["deletionEvents"] = deletion_events
    for field, value in incoming.items():
        if field in skipped:
            continue
        current_ts = _budget_timestamp_value((current_meta.get("topLevel") or {}).get(field))
        incoming_ts = _budget_timestamp_value((incoming_meta.get("topLevel") or {}).get(field))
        if field not in current:
            merged[field] = config_store._json_clone(value)
        elif incoming_ts or current_ts:
            if _budget_incoming_wins(merged.get(field), value, current_ts, incoming_ts):
                merged[field] = config_store._json_clone(value)
        elif take_incoming_blob:
            merged[field] = config_store._json_clone(value)
    merged.update(
        _merge_budget_available_tag_state(
            current,
            incoming,
            _budget_timestamp_value((current_meta.get("topLevel") or {}).get("availableTags")),
            _budget_timestamp_value((incoming_meta.get("topLevel") or {}).get("availableTags")),
        )
    )
    if "catalogLibrary" in current or "catalogLibrary" in incoming:
        definitions = {}
        for library in (current.get("catalogLibrary"), incoming.get("catalogLibrary")):
            for definition in (library or {}).get("definitions", []):
                prior = definitions.get(definition["id"])
                if prior is not None and (
                    prior.get("kind") != definition.get("kind")
                    or prior.get("type") != definition.get("type")
                    or (
                        prior.get("financialType")
                        and definition.get("financialType")
                        and prior["financialType"] != definition["financialType"]
                    )
                    or (
                        "originKey" in prior
                        and "originKey" in definition
                        and prior["originKey"] != definition["originKey"]
                    )
                ):
                    raise BudgetCatalogMergeConflict("conflicting Budget library definition identity")
                if (
                    prior is None
                    or (definition.get("deletedAt") and not prior.get("deletedAt"))
                    or (
                        bool(definition.get("deletedAt")) == bool(prior.get("deletedAt"))
                        and _budget_incoming_wins(
                            prior,
                            definition,
                            _budget_timestamp_value(prior.get("deletedAt") or prior.get("updatedAt")),
                            _budget_timestamp_value(definition.get("deletedAt") or definition.get("updatedAt")),
                        )
                    )
                ):
                    definitions[definition["id"]] = config_store._json_clone(definition)
                selected = definitions[definition["id"]]
                for field in ("financialType", "originKey"):
                    if field not in selected:
                        if prior is not None and field in prior:
                            selected[field] = config_store._json_clone(prior[field])
                        elif field in definition:
                            selected[field] = config_store._json_clone(definition[field])
        merged["catalogLibrary"] = {"version": 1, "definitions": [definitions[key] for key in sorted(definitions)]}
        legacy_definitions = {
            identity: definition
            for identity, definition in definitions.items()
            if not any(
                event["scope"]["kind"] == "definition" and event["scope"]["definitionId"] == identity
                for event in deletion_events
            )
        }
        if any(definition.get("deletedAt") for definition in legacy_definitions.values()):
            definition_resolver = _budget_deletion_definition_resolver(merged)
            for source in (current, incoming):
                for data in (source.get("years") or {}).values():
                    assert_unambiguous_legacy_budget_deletion(
                        data,
                        data.get("rowDeletionTombstones") or {},
                        definitions=legacy_definitions,
                        events=deletion_events,
                        definition_id=definition_resolver,
                    )
                    row_deletions = expand_budget_row_deletions(
                        data,
                        data.get("rowDeletionTombstones"),
                        clock=_budget_timestamp_value,
                        tie_key=_budget_merge_tie_key,
                        definitions=legacy_definitions,
                        definition_id=definition_resolver,
                    )
                    if row_deletions:
                        data["rowDeletionTombstones"] = row_deletions

    years = {}
    incarnation_choices = {}
    current_years = current.get("years") or {}
    incoming_years = incoming.get("years") or {}
    for year in set(current_years) | set(incoming_years):
        current_ts = _budget_year_semantic_latest_ts(current, year)
        incoming_ts = _budget_year_semantic_latest_ts(incoming, year)
        tombstone_ts = _budget_timestamp_value(tombstones.get(year))
        if tombstone_ts and tombstone_ts >= max(current_ts, incoming_ts):
            continue
        if tombstone_ts:
            tombstones.pop(year, None)
        if current_years.get(year) and not incoming_years.get(year):
            incarnation_choices[year] = "current"
        elif not current_years.get(year) and incoming_years.get(year):
            incarnation_choices[year] = "incoming"
        elif current_years.get(year) and incoming_years.get(year):
            incarnation_order = _compare_budget_year_incarnations(current_years[year], incoming_years[year])
            if incarnation_order > 0:
                incarnation_choices[year] = "current"
            elif incarnation_order < 0:
                incarnation_choices[year] = "incoming"
        years[year] = _merge_budget_year(
            current_years.get(year), incoming_years.get(year), current_meta, incoming_meta, year
        )

    hashes = [
        *((current.get("imports") or {}).get("appliedHashes") or []),
        *((incoming.get("imports") or {}).get("appliedHashes") or []),
    ]
    merged["years"] = years
    merged = observe_budget_deletion_relations(
        merged,
        current,
        incoming,
        tie_key=_budget_merge_tie_key,
        definition_id=_budget_deletion_definition_resolver(merged),
    )
    merged = _reconcile_budget_structure_tag_identities(
        _reconcile_budget_financial_identities(_reconcile_budget_transaction_locations(merged, current, incoming))
    )
    merged["yearTombstones"] = tombstones
    merged["fxRatesByDate"] = _merge_budget_fx_rates_by_date(
        current.get("fxRatesByDate"), incoming.get("fxRatesByDate")
    )
    merged["importRules"] = _merge_budget_import_rules(current.get("importRules"), incoming.get("importRules"))
    merged["imports"] = {**(current.get("imports") or {}), **(incoming.get("imports") or {})}
    merged["imports"]["appliedHashes"] = hashes
    merged["imports"]["appliedHashes"] = _reconcile_budget_applied_hashes(merged)
    merged["_mergeMeta"] = {
        "topLevel": _merge_budget_timestamp_map(current_meta.get("topLevel"), incoming_meta.get("topLevel")),
        "years": _merge_budget_year_meta(current_meta.get("years"), incoming_meta.get("years"), incarnation_choices),
    }
    merged["_meta"] = incoming_meta_blob
    return merged


class BudgetConfigValidationError(ValueError):
    pass


class BudgetConfigMergeConflict(ValueError):
    pass


class BudgetCatalogMergeConflict(BudgetConfigMergeConflict):
    pass


_BUDGET_MAX_FUTURE_CLOCK_SKEW = timedelta(minutes=5)
_BUDGET_GROUP_TYPES = ("income", "expense", "discretionary", "savings")


def _parse_budget_timestamp(value):
    if not isinstance(value, str):
        return None
    match = _re.fullmatch(
        r"\d{4}-\d{2}-\d{2}T(?P<hour>\d{2}):(?P<minute>\d{2}):(?P<second>\d{2})"
        r"(?:\.\d{1,6})?(?:Z|[+-](?P<offset_hour>\d{2}):(?P<offset_minute>\d{2}))",
        value,
    )
    if not match:
        return None
    if int(match["hour"]) > 23 or int(match["minute"]) > 59 or int(match["second"]) > 59:
        return None
    if match["offset_hour"] is not None and (int(match["offset_hour"]) > 23 or int(match["offset_minute"]) > 59):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _budget_valid_timestamp(value, *, now=None) -> bool:
    parsed = _parse_budget_timestamp(value)
    if parsed is None:
        return False
    trusted_now = now or datetime.now(timezone.utc)
    try:
        return parsed.astimezone(timezone.utc) <= trusted_now.astimezone(timezone.utc) + _BUDGET_MAX_FUTURE_CLOCK_SKEW
    except (OverflowError, ValueError):
        return False


def _validate_budget_optional_text_fields(record, fields, label, *, nullable=False) -> None:
    if any(
        field in record and not (nullable and record[field] is None) and not isinstance(record[field], str)
        for field in fields
    ):
        raise BudgetConfigValidationError(f"budget {label} text is invalid")


def _budget_household_share_amount(amount: int | float, currency: str, share: dict) -> float:
    if (
        isinstance(amount, bool)
        or not isinstance(amount, (int, float))
        or abs(amount) > 1.7976931348623157e308
        or not math.isfinite(amount)
        or not isinstance(currency, str)
        or not _re.fullmatch(r"[A-Z]{3}", currency)
        or not isinstance(share, dict)
        or (
            "baseAmount" in share
            and (
                isinstance(share["baseAmount"], bool)
                or not isinstance(share["baseAmount"], (int, float))
                or abs(share["baseAmount"]) > 1.7976931348623157e308
                or not math.isfinite(share["baseAmount"])
            )
        )
        or any(
            isinstance(share.get(key), bool) or not isinstance(share.get(key), (int, float))
            for key in ("numerator", "denominator")
        )
        or not (0 <= share["numerator"] <= share["denominator"] <= 1_000_000)
        or share["denominator"] == 0
        or any(not float(share[key]).is_integer() for key in ("numerator", "denominator"))
    ):
        raise BudgetConfigValidationError("budget household share is invalid")
    zero_decimal = {
        "BIF",
        "CLP",
        "DJF",
        "GNF",
        "ISK",
        "JPY",
        "KMF",
        "KRW",
        "PYG",
        "RWF",
        "UGX",
        "UYI",
        "VND",
        "VUV",
        "XAF",
        "XOF",
        "XPF",
    }
    three_decimal = {"BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"}
    digits = (
        0 if currency in zero_decimal else 3 if currency in three_decimal else 4 if currency in {"CLF", "UYW"} else 2
    )
    coefficient, scale = Decimal(str(abs(amount))).as_integer_ratio()
    numerator = coefficient * int(share["numerator"]) * 10**digits
    denominator = scale * int(share["denominator"])
    units = (2 * numerator + denominator) // (2 * denominator)
    if units > 2**53 - 1:
        raise BudgetConfigValidationError("budget household share exceeds exact minor-unit bounds")
    result = units / 10**digits
    return -result if amount < 0 and result else result


def _validate_budget_transaction_review(tx: dict) -> None:
    if "importSourceEvidence" in tx:
        evidence = tx["importSourceEvidence"]
        if not isinstance(evidence, list) or not 1 <= len(evidence) <= 256:
            raise BudgetConfigValidationError("budget import source evidence is invalid")
        for entry in evidence:
            if (
                not isinstance(entry, dict)
                or not entry
                or set(entry) - {"source", "fingerprint"}
                or ("fingerprint" in entry and (not isinstance(entry["fingerprint"], str) or not entry["fingerprint"]))
            ):
                raise BudgetConfigValidationError("budget import source evidence is invalid")
            if "source" in entry:
                _validate_budget_transaction_review({"importSource": entry["source"]})
        observed = list(evidence)
        projection = {}
        if tx.get("importSource"):
            projection["source"] = tx["importSource"]
        if tx.get("importFingerprint"):
            projection["fingerprint"] = tx["importFingerprint"]
        if projection:
            observed.append(projection)
        if len({_budget_merge_tie_key(entry) for entry in observed}) > 256:
            raise BudgetConfigValidationError("budget import source evidence exceeds its bound")
    source = tx.get("importSource")
    if "importSource" in tx:
        amount = source.get("amount") if isinstance(source, dict) else None
        if (
            not isinstance(source, dict)
            or isinstance(amount, bool)
            or not isinstance(amount, (int, float))
            or abs(amount) > 1.7976931348623157e308
            or not math.isfinite(amount)
            or not iso_date._budget_valid_date(source.get("date"))
            or not isinstance(source.get("currency"), str)
            or not _re.fullmatch(r"[A-Z]{3}", source["currency"])
            or any(not isinstance(source.get(key), str) for key in ("bank", "payee", "description"))
        ):
            raise BudgetConfigValidationError("budget transaction import source is invalid")
    share = tx.get("householdShare")
    intent = tx.get("householdShareIntent")
    currency = (
        intent.get("currency", source["currency"] if source else None)
        if isinstance(intent, dict)
        else source["currency"]
        if source
        else None
    )
    if share is not None:
        if not source or not isinstance(share, dict) or tx.get("currency") != currency:
            raise BudgetConfigValidationError("budget household share requires matching source currency")
        sources = [entry["source"] for entry in tx.get("importSourceEvidence", []) if "source" in entry] + [source]
        if ("baseAmount" not in share and len({entry["amount"] for entry in sources}) > 1) or (
            (not isinstance(intent, dict) or "currency" not in intent)
            and len({entry["currency"] for entry in sources}) > 1
        ):
            raise BudgetConfigValidationError("budget household share basis is ambiguous")
        if tx["amount"] != _budget_household_share_amount(share.get("baseAmount", source["amount"]), currency, share):
            raise BudgetConfigValidationError("budget household share amount is inconsistent")
    if "householdShareIntent" in tx:
        intent = tx["householdShareIntent"]
        if (
            not source
            or not isinstance(intent, dict)
            or "value" not in intent
            or not _budget_valid_timestamp(intent.get("updatedAt"))
            or _budget_timestamp_value(intent.get("updatedAt")) > _budget_tx_ts(tx)
        ):
            raise BudgetConfigValidationError("budget household share intent is invalid")
        sources = [entry["source"] for entry in tx.get("importSourceEvidence", []) if "source" in entry] + [source]
        if "currency" in intent and (
            not isinstance(intent["currency"], str)
            or not _re.fullmatch(r"[A-Z]{3}", intent["currency"])
            or not any(entry["currency"] == intent["currency"] for entry in sources)
        ):
            raise BudgetConfigValidationError("budget household share currency is invalid")
        if intent["value"] is not None:
            value = intent["value"]
            if isinstance(value, dict) and (
                ("baseAmount" not in value and len({entry["amount"] for entry in sources}) > 1)
                or ("currency" not in intent and len({entry["currency"] for entry in sources}) > 1)
            ):
                raise BudgetConfigValidationError("budget household share basis is ambiguous")
            _budget_household_share_amount(
                value.get("baseAmount", source["amount"]) if isinstance(value, dict) else source["amount"],
                currency,
                value,
            )
        if "householdShare" not in tx or tx["householdShare"] != _active_budget_household_share(tx, intent):
            raise BudgetConfigValidationError("budget active household share differs from its intent")


def _validate_budget_optional_timestamp_fields(record, fields, label) -> None:
    if any(field in record and record[field] != "" and not _budget_valid_timestamp(record[field]) for field in fields):
        raise BudgetConfigValidationError(f"budget {label} time is invalid")


def _validate_budget_optional_count_fields(record, fields, label) -> None:
    if any(
        field in record and (isinstance(record[field], bool) or not isinstance(record[field], int) or record[field] < 0)
        for field in fields
    ):
        raise BudgetConfigValidationError(f"budget {label} count is invalid")


def _validate_budget_timestamp_map(value, label) -> None:
    if not isinstance(value, dict) or any(
        not isinstance(key, str) or not key or not _budget_valid_timestamp(timestamp)
        for key, timestamp in value.items()
    ):
        raise BudgetConfigValidationError(f"budget {label} timestamps are invalid")


def _validate_budget_identity_map(value, label) -> None:
    if not isinstance(value, dict) or any(
        not isinstance(name, str)
        or not name.strip()
        or (item_id is not None and (not isinstance(item_id, str) or not item_id or item_id != item_id.strip()))
        for name, item_id in value.items()
    ):
        raise BudgetConfigValidationError(f"budget {label} identities are invalid")


def _validate_budget_financial_reference(label, item_id, live_item_ids_by_name) -> None:
    if item_id is not None and (not isinstance(label, str) or not label.strip()):
        raise BudgetConfigValidationError("budget financial reference requires a label")
    live_item_id = live_item_ids_by_name.get(label.strip()) if isinstance(label, str) else None
    if live_item_id is not None and item_id != live_item_id:
        raise BudgetConfigValidationError("budget live item label has a conflicting stable identity")


def _validate_budget_config_for_persistence(value, *, allow_legacy_repair=False) -> None:
    cfg = config_store._strip_config_meta(value)
    if not isinstance(cfg, dict):
        raise BudgetConfigValidationError("budget root must be an object")
    catalog_issues = validate_budget_catalog_metadata(cfg) + validate_budget_library(
        cfg, valid_timestamp=_budget_valid_timestamp
    )
    if catalog_issues:
        raise BudgetConfigValidationError(catalog_issues[0]["message"])
    if not isinstance(cfg.get("baseCurrency"), str) or not _re.fullmatch(r"[A-Z]{3}", cfg["baseCurrency"]):
        raise BudgetConfigValidationError("budget base currency is invalid")
    if ("replacementId" in cfg or "replacementCreatedAt" in cfg) and (
        not isinstance(cfg.get("replacementId"), str)
        or not cfg["replacementId"]
        or cfg["replacementId"] != cfg["replacementId"].strip()
        or not _budget_valid_timestamp(cfg.get("replacementCreatedAt"))
    ):
        raise BudgetConfigValidationError("budget replacement identity is invalid")
    schema_version = cfg.get("schemaVersion")
    legacy_repair = allow_legacy_repair and schema_version == 1
    if isinstance(schema_version, bool) or (schema_version != 2 and not legacy_repair):
        raise BudgetConfigValidationError("budget schema version is unsupported")
    decimals = cfg.get("decimals")
    if isinstance(decimals, bool) or not isinstance(decimals, int) or decimals not in {0, 1, 2}:
        raise BudgetConfigValidationError("budget decimal places are invalid")
    available_tags = cfg.get("availableTags")
    if not isinstance(available_tags, list) or any(
        not isinstance(tag, str) or not tag.strip() for tag in available_tags
    ):
        raise BudgetConfigValidationError("budget available tags are invalid")
    available_tag_ids = cfg.get("availableTagIds")
    if "availableTagIds" in cfg and (
        not isinstance(available_tag_ids, dict)
        or any(
            tag not in available_tags or not isinstance(tag_id, str) or not tag_id or tag_id != tag_id.strip()
            for tag, tag_id in available_tag_ids.items()
        )
        or any(tag not in available_tag_ids for tag in available_tags)
    ):
        raise BudgetConfigValidationError("budget available tag identities are invalid")

    def validate_structure_tag_refs(node, label):
        refs = node.get("tagRefs")
        if "tagRefs" not in node:
            return
        tags = node.get("tags") or []
        if (
            not isinstance(refs, dict)
            or any(
                tag not in tags
                or not isinstance(tag_id, str)
                or not tag_id
                or tag_id != tag_id.strip()
                or (tag in available_tags and (available_tag_ids or {}).get(tag) != tag_id)
                for tag, tag_id in refs.items()
            )
            or any(tag not in refs for tag in tags)
        ):
            raise BudgetConfigValidationError(f"budget {label} tag references are invalid")

    fx_rates = cfg.get("fxRates")
    fx_rates_by_date = cfg.get("fxRatesByDate")
    if not isinstance(fx_rates, dict) or not isinstance(fx_rates_by_date, dict):
        raise BudgetConfigValidationError("budget FX caches are invalid")
    for pair, entry in fx_rates.items():
        rate = entry.get("rate") if isinstance(entry, dict) else entry
        if (
            not _re.fullmatch(r"[A-Z]{3}/[A-Z]{3}", str(pair))
            or isinstance(rate, bool)
            or not isinstance(rate, (int, float))
            or not math.isfinite(rate)
            or rate <= 0
        ):
            raise BudgetConfigValidationError("budget FX rate is invalid")
        if isinstance(entry, dict):
            if entry.get("date") is not None and not iso_date._budget_valid_date(entry["date"]):
                raise BudgetConfigValidationError("budget FX observation date is invalid")
            _validate_budget_optional_timestamp_fields(entry, ("fetchedAt", "updatedAt"), "FX")
            if "provisional" in entry and not isinstance(entry["provisional"], bool):
                raise BudgetConfigValidationError("budget FX provisional flag is invalid")
    for pair, entries in fx_rates_by_date.items():
        if not _re.fullmatch(r"[A-Z]{3}/[A-Z]{3}", str(pair)) or not isinstance(entries, dict):
            raise BudgetConfigValidationError("budget dated FX pair is invalid")
        for requested_date, entry in entries.items():
            if not iso_date._budget_valid_date(requested_date):
                raise BudgetConfigValidationError("budget dated FX request date is invalid")
            rate = entry.get("rate") if isinstance(entry, dict) else None
            if (
                not isinstance(entry, dict)
                or isinstance(rate, bool)
                or not isinstance(rate, (int, float))
                or not math.isfinite(rate)
                or rate <= 0
            ):
                raise BudgetConfigValidationError("budget dated FX rate is invalid")
            observed_date = entry.get("date")
            if observed_date is not None and not iso_date._budget_valid_date(observed_date):
                raise BudgetConfigValidationError("budget FX observation date is invalid")
            if observed_date is not None and observed_date > requested_date:
                raise BudgetConfigValidationError("budget FX observation date follows its request date")
            if "fetchedAt" in entry and not _budget_valid_timestamp(entry["fetchedAt"]):
                raise BudgetConfigValidationError("budget FX fetch time is invalid")
            if "updatedAt" in entry and not _budget_valid_timestamp(entry["updatedAt"]):
                raise BudgetConfigValidationError("budget FX update time is invalid")
            parsed_fetched_at = _parse_budget_timestamp(entry.get("fetchedAt"))
            if entry.get("provisional") is False and (
                (
                    parsed_fetched_at is not None
                    and parsed_fetched_at.astimezone(timezone.utc).date().isoformat() < requested_date
                )
                or (parsed_fetched_at is None and observed_date is not None and observed_date < requested_date)
                or (parsed_fetched_at is None and observed_date is None)
            ):
                raise BudgetConfigValidationError(
                    "budget FX finality requires acquisition on or after its request date"
                )
            if "provisional" in entry and not isinstance(entry["provisional"], bool):
                raise BudgetConfigValidationError("budget FX provisional flag is invalid")
    imports_state = cfg.get("imports")
    if not isinstance(imports_state, dict) or not isinstance(imports_state.get("appliedHashes"), list):
        raise BudgetConfigValidationError("budget import state is invalid")
    if any(not isinstance(hash_value, str) or not hash_value.strip() for hash_value in imports_state["appliedHashes"]):
        raise BudgetConfigValidationError("budget applied hashes are invalid")
    import_rules = cfg.get("importRules")
    if not isinstance(import_rules, list) or any(
        not isinstance(rule, dict)
        or not isinstance(rule.get("id"), str)
        or not rule["id"].strip()
        or rule.get("action") != "suppress_auto_tag"
        or not isinstance(rule.get("match"), dict)
        or not isinstance(rule["match"].get("merchant"), str)
        or not rule["match"]["merchant"].strip()
        for rule in import_rules
    ):
        raise BudgetConfigValidationError("budget import rules are invalid")
    for rule in import_rules:
        _validate_budget_optional_text_fields(rule, ("reason",), "import rule")
        _validate_budget_optional_text_fields(rule["match"], ("bank", "currency", "direction"), "import rule match")
        _validate_budget_optional_timestamp_fields(rule, ("createdAt", "updatedAt"), "import rule")
    _validate_budget_timestamp_map(cfg.get("yearTombstones"), "year tombstone")
    tag_warnings = cfg.get("tagHealthWarnings")
    if not isinstance(tag_warnings, list) or any(
        not isinstance(warning, dict)
        or not isinstance(warning.get("id"), str)
        or not warning["id"].strip()
        or not isinstance(warning.get("code"), str)
        or not warning["code"].strip()
        or not isinstance(warning.get("message"), str)
        or not warning["message"].strip()
        or ("year" in warning and (isinstance(warning["year"], bool) or not isinstance(warning["year"], int)))
        or (
            "month" in warning
            and (
                isinstance(warning["month"], bool)
                or not isinstance(warning["month"], int)
                or warning["month"] not in range(1, 13)
            )
        )
        or any(field in warning and not isinstance(warning[field], str) for field in ("legacyTag", "targetItem"))
        or any(
            field in warning
            and (
                isinstance(warning[field], bool)
                or not isinstance(warning[field], (int, float))
                or not math.isfinite(warning[field])
            )
            for field in ("transactionAmount", "manualAmount")
        )
        for warning in tag_warnings
    ):
        raise BudgetConfigValidationError("budget tag health warnings are invalid")
    merge_meta = cfg.get("_mergeMeta")
    if "_mergeMeta" in cfg:
        if not isinstance(merge_meta, dict):
            raise BudgetConfigValidationError("budget merge metadata is invalid")
        _validate_budget_timestamp_map(merge_meta.get("topLevel", {}), "top-level merge")
        year_meta = merge_meta.get("years", {})
        if not isinstance(year_meta, dict):
            raise BudgetConfigValidationError("budget year merge metadata is invalid")
        for metadata in year_meta.values():
            if not isinstance(metadata, dict):
                raise BudgetConfigValidationError("budget year merge metadata is invalid")
            if "__year" in metadata and not _budget_valid_timestamp(metadata["__year"]):
                raise BudgetConfigValidationError("budget year merge time is invalid")
            _validate_budget_timestamp_map(metadata.get("months", {}), "month merge")
    years = cfg.get("years")
    if not isinstance(years, dict):
        raise BudgetConfigValidationError("budget years must be an object")
    transaction_ids = set()
    import_batch_ids = set()
    for year, year_data in years.items():
        if not _re.fullmatch(r"\d{4}", str(year)) or not isinstance(year_data, dict):
            raise BudgetConfigValidationError("budget year is invalid")
        has_incarnation_id = "incarnationId" in year_data
        has_incarnation_created_at = "incarnationCreatedAt" in year_data
        if has_incarnation_id != has_incarnation_created_at:
            raise BudgetConfigValidationError("budget year incarnation metadata is incomplete")
        if has_incarnation_id and (
            not isinstance(year_data["incarnationId"], str)
            or not year_data["incarnationId"]
            or year_data["incarnationId"] != year_data["incarnationId"].strip()
            or not _budget_valid_timestamp(year_data["incarnationCreatedAt"])
        ):
            raise BudgetConfigValidationError("budget year incarnation metadata is invalid")
        if year_data.get("type") not in ("dynamic", "static") or not isinstance(year_data.get("groups"), list):
            raise BudgetConfigValidationError("budget year shape is invalid")
        if schema_version == 2 and year_data["type"] == "static" and "months" in year_data:
            raise BudgetConfigValidationError("budget static year has a dynamic financial container")
        if (
            schema_version == 2
            and year_data["type"] == "dynamic"
            and any(field in year_data for field in ("values", "valueItemIds", "staticValueMeta"))
        ):
            raise BudgetConfigValidationError("budget dynamic year has a static financial container")
        names = set()
        live_item_ids_by_name = {}
        live_item_types_by_id = {}
        schema_ids = set()
        for group in year_data["groups"]:
            if not isinstance(group, dict):
                raise BudgetConfigValidationError("budget group type is invalid")
            group_type = group.get("type")
            if group_type not in _BUDGET_GROUP_TYPES and not legacy_repair:
                raise BudgetConfigValidationError("budget group type is invalid")
            group_id = group.get("id")
            if not isinstance(group_id, str) or not group_id or group_id != group_id.strip() or group_id in schema_ids:
                raise BudgetConfigValidationError("budget schema IDs must be non-empty and unique")
            schema_ids.add(group_id)
            if "order" in group and (
                isinstance(group["order"], bool)
                or not isinstance(group["order"], (int, float))
                or not math.isfinite(group["order"])
            ):
                raise BudgetConfigValidationError("budget group order is invalid")
            if not _budget_valid_timestamp(group.get("updatedAt")):
                raise BudgetConfigValidationError("budget group time is invalid")
            if (not isinstance(group.get("name"), str) or not group["name"].strip()) and not legacy_repair:
                raise BudgetConfigValidationError("budget group name is invalid")
            if "tags" in group and (
                not isinstance(group["tags"], list) or any(not isinstance(tag, str) for tag in group["tags"])
            ):
                raise BudgetConfigValidationError("budget group tags are invalid")
            validate_structure_tag_refs(group, "group")
            if not isinstance(group.get("categories"), list):
                raise BudgetConfigValidationError("budget categories must be an array")
            for category in group["categories"]:
                if not isinstance(category, dict) or not isinstance(category.get("items"), list):
                    raise BudgetConfigValidationError("budget items must be an array")
                category_id = category.get("id")
                if (
                    not isinstance(category_id, str)
                    or not category_id
                    or category_id != category_id.strip()
                    or category_id in schema_ids
                ):
                    raise BudgetConfigValidationError("budget schema IDs must be non-empty and unique")
                schema_ids.add(category_id)
                if "order" in category and (
                    isinstance(category["order"], bool)
                    or not isinstance(category["order"], (int, float))
                    or not math.isfinite(category["order"])
                ):
                    raise BudgetConfigValidationError("budget category order is invalid")
                if not _budget_valid_timestamp(category.get("updatedAt")):
                    raise BudgetConfigValidationError("budget category time is invalid")
                if (not isinstance(category.get("name"), str) or not category["name"].strip()) and not legacy_repair:
                    raise BudgetConfigValidationError("budget category name is invalid")
                if "tags" in category and (
                    not isinstance(category["tags"], list) or any(not isinstance(tag, str) for tag in category["tags"])
                ):
                    raise BudgetConfigValidationError("budget category tags are invalid")
                validate_structure_tag_refs(category, "category")
                for item in category["items"]:
                    name = item.get("name") if isinstance(item, dict) else None
                    valid_name = isinstance(name, str) and bool(name.strip())
                    duplicate_name = valid_name and name.strip() in names
                    if (not valid_name or duplicate_name) and not legacy_repair:
                        raise BudgetConfigValidationError("budget item names must be unique")
                    item_id = item.get("id")
                    if (
                        not isinstance(item_id, str)
                        or not item_id
                        or item_id != item_id.strip()
                        or item_id in schema_ids
                    ):
                        raise BudgetConfigValidationError("budget schema IDs must be non-empty and unique")
                    schema_ids.add(item_id)
                    if valid_name and not duplicate_name:
                        names.add(name.strip())
                        live_item_ids_by_name[name.strip()] = item_id
                        if group_type in _BUDGET_GROUP_TYPES:
                            live_item_types_by_id[item_id] = group_type
                    if "order" in item and (
                        isinstance(item["order"], bool)
                        or not isinstance(item["order"], (int, float))
                        or not math.isfinite(item["order"])
                    ):
                        raise BudgetConfigValidationError("budget item order is invalid")
                    if not _budget_valid_timestamp(item.get("updatedAt")):
                        raise BudgetConfigValidationError("budget item time is invalid")
                    if "tags" in item and (
                        not isinstance(item["tags"], list) or any(not isinstance(tag, str) for tag in item["tags"])
                    ):
                        raise BudgetConfigValidationError("budget item tags are invalid")
                    validate_structure_tag_refs(item, "item")
        if "schemaTombstones" in year_data:
            _validate_budget_timestamp_map(year_data["schemaTombstones"], "schema tombstone")
        if year_data["type"] == "static":
            values = year_data.get("values")
            if not isinstance(values, dict) or any(
                not isinstance(series, list)
                or len(series) != 12
                or any(
                    isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number)
                    for number in series
                )
                for series in values.values()
            ):
                raise BudgetConfigValidationError("budget static values are invalid")
            identities = year_data.get("valueItemIds")
            if not isinstance(identities, dict) or any(label not in identities for label in values):
                raise BudgetConfigValidationError("budget exact v2 static values require stable identities")
            _validate_budget_identity_map(identities, "static value")
            for label, series in values.items():
                item_id = identities.get(label)
                group_type = live_item_types_by_id.get(item_id)
                if (group_type == "income" and any(number < 0 for number in series)) or (
                    group_type in ("expense", "discretionary") and any(number > 0 for number in series)
                ):
                    raise BudgetConfigValidationError("budget static value sign conflicts with group type")
            for label in values:
                _validate_budget_financial_reference(label, identities[label], live_item_ids_by_name)
            static_meta = year_data.get("staticValueMeta")
            if (
                not isinstance(static_meta, dict)
                or any(label not in static_meta for label in values)
                or any(
                    not isinstance(stamps, list)
                    or len(stamps) != 12
                    or any(stamp is not None and not _budget_valid_timestamp(stamp) for stamp in stamps)
                    or any(
                        number != 0 and not _budget_valid_timestamp(stamps[index])
                        for index, number in enumerate(values.get(label, []))
                    )
                    for label, stamps in static_meta.items()
                )
            ):
                raise BudgetConfigValidationError("budget static value metadata is invalid")
            if set(values) != set(identities) or set(values) != set(static_meta):
                raise BudgetConfigValidationError(
                    "budget exact v2 static values, identities, and metadata must own the same labels"
                )
            continue
        months = year_data.get("months")
        if not isinstance(months, dict):
            raise BudgetConfigValidationError("budget months must be an object")
        for month, month_data in months.items():
            if str(month) not in {str(number) for number in range(1, 13)} or not isinstance(month_data, dict):
                raise BudgetConfigValidationError("budget month is invalid")
            transactions = month_data.get("transactions")
            manual_entries = month_data.get("manualEntries")
            if not isinstance(transactions, list) or not isinstance(manual_entries, dict):
                raise BudgetConfigValidationError("budget month content is invalid")
            identities = month_data.get("manualEntryItemIds")
            if not isinstance(identities, dict) or any(label not in identities for label in manual_entries):
                raise BudgetConfigValidationError("budget exact v2 manual entries require stable identities")
            _validate_budget_identity_map(identities, "manual entry")
            for label in manual_entries:
                _validate_budget_financial_reference(label, identities[label], live_item_ids_by_name)
            manual_meta = month_data.get("manualEntryMeta")
            if (
                not isinstance(manual_meta, dict)
                or any(
                    label not in manual_meta
                    or not isinstance(manual_meta[label], dict)
                    or not _budget_valid_timestamp(manual_meta[label].get("updatedAt"))
                    for label in manual_entries
                )
                or any(
                    not isinstance(metadata, dict)
                    or ("updatedAt" in metadata and not _budget_valid_timestamp(metadata["updatedAt"]))
                    or ("deletedAt" in metadata and not _budget_valid_timestamp(metadata["deletedAt"]))
                    or (("updatedAt" in metadata) == ("deletedAt" in metadata))
                    for metadata in manual_meta.values()
                )
            ):
                raise BudgetConfigValidationError("budget manual entry metadata is invalid")
            manual_labels = set(manual_entries) | set(identities) | set(manual_meta)
            for label in manual_labels:
                metadata = manual_meta.get(label)
                has_value = label in manual_entries
                has_identity = label in identities
                owns_update = (
                    isinstance(metadata, dict) and "updatedAt" in metadata and "deletedAt" not in metadata and has_value
                )
                owns_deletion = (
                    isinstance(metadata, dict)
                    and "deletedAt" in metadata
                    and "updatedAt" not in metadata
                    and not has_value
                )
                if not has_identity or not (owns_update or owns_deletion):
                    raise BudgetConfigValidationError(
                        "budget exact v2 manual values require matching identity and lifecycle ownership"
                    )
            for tx in transactions:
                amount = tx.get("amount") if isinstance(tx, dict) else None
                if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount):
                    raise BudgetConfigValidationError("budget transaction amount is invalid")
                _validate_budget_transaction_review(tx)
                tx_date = tx.get("date")
                transaction_id = tx.get("id")
                if (
                    not isinstance(transaction_id, str)
                    or not transaction_id
                    or transaction_id != transaction_id.strip()
                    or transaction_id in transaction_ids
                ):
                    raise BudgetConfigValidationError("budget transaction IDs must be non-empty and unique")
                transaction_ids.add(transaction_id)
                currency = tx.get("currency")
                if not isinstance(currency, str) or not _re.fullmatch(r"[A-Z]{3}", currency):
                    raise BudgetConfigValidationError("budget transaction currency is invalid")
                tag = tx.get("tag")
                if tag is not None and not isinstance(tag, str):
                    raise BudgetConfigValidationError("budget transaction tag is invalid")
                if "tagItemId" not in tx:
                    raise BudgetConfigValidationError(
                        "budget exact v2 transactions require an explicit stable identity"
                    )
                tag_item_id = tx.get("tagItemId")
                if tag_item_id is not None and (
                    not isinstance(tag_item_id, str) or not tag_item_id or tag_item_id != tag_item_id.strip()
                ):
                    raise BudgetConfigValidationError("budget transaction item identity is invalid")
                if "tagItemId" in tx:
                    _validate_budget_financial_reference(tag, tag_item_id, live_item_ids_by_name)
                _validate_budget_optional_text_fields(
                    tx,
                    ("payee", "description", "bank", "account", "category", "note", "importFingerprint"),
                    "transaction",
                    nullable=True,
                )
                for field in ("importBatchId", "sourceImportBatchId"):
                    if (
                        field in tx
                        and tx[field] is not None
                        and (not isinstance(tx[field], str) or not tx[field] or tx[field] != tx[field].strip())
                    ):
                        raise BudgetConfigValidationError("budget transaction identity is invalid")
                moved_from_period = tx.get("movedFromPeriod")
                if moved_from_period is not None and (
                    not isinstance(moved_from_period, str)
                    or not _re.fullmatch(r"\d{4}-(?:0[1-9]|1[0-2])", moved_from_period)
                ):
                    raise BudgetConfigValidationError("budget transaction move period is invalid")
                _validate_budget_optional_timestamp_fields(
                    tx, ("created", "updatedAt", "updated_at", "last_modified_at"), "transaction"
                )
                if not _budget_valid_timestamp(tx.get("updatedAt")):
                    raise BudgetConfigValidationError("budget exact v2 transaction update time is required")
                if not iso_date._budget_valid_date(tx_date):
                    raise BudgetConfigValidationError("budget transaction date is invalid")
                parsed_date = date.fromisoformat(tx_date)
                if (parsed_date.year != int(year) or parsed_date.month != int(month)) and not legacy_repair:
                    raise BudgetConfigValidationError("budget transaction period is invalid")
            imports = month_data.get("imports", [])
            if not isinstance(imports, list):
                raise BudgetConfigValidationError("budget import batches must be an array")
            for batch in imports:
                batch_id = batch.get("id") if isinstance(batch, dict) else None
                if (
                    not isinstance(batch_id, str)
                    or not batch_id
                    or batch_id != batch_id.strip()
                    or batch_id in import_batch_ids
                ):
                    raise BudgetConfigValidationError("budget import batch IDs must be non-empty and unique")
                import_batch_ids.add(batch_id)
                if not isinstance(batch.get("hash"), str) or not batch["hash"].strip():
                    raise BudgetConfigValidationError("budget import batch hash is invalid")
                _validate_budget_optional_text_fields(batch, ("fileName", "bank"), "import batch")
                content_hash = batch.get("contentHash")
                if content_hash is not None and (not isinstance(content_hash, str) or not content_hash.strip()):
                    raise BudgetConfigValidationError("budget import content hash is invalid")
                _validate_budget_optional_timestamp_fields(batch, ("importedAt", "lastReviewedAt"), "import batch")
                if not _budget_valid_timestamp(batch.get("importedAt")):
                    raise BudgetConfigValidationError("budget exact v2 import time is required")
                _validate_budget_optional_count_fields(
                    batch,
                    (
                        "reviewCount",
                        "txCount",
                        "rawTxCount",
                        "skippedDuplicateCount",
                        "updatedExistingCount",
                    ),
                    "import batch",
                )
            if any(
                isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount)
                for amount in manual_entries.values()
            ):
                raise BudgetConfigValidationError("budget manual entry is invalid")
            for field in ("importBatchTombstones", "transactionTombstones"):
                if field in month_data:
                    _validate_budget_timestamp_map(month_data[field], field)
            if "clearedAt" in month_data and not _budget_valid_timestamp(month_data["clearedAt"]):
                raise BudgetConfigValidationError("budget month clear time is invalid")


def _validate_legacy_budget_traversal_shapes(cfg):
    def container(record, field, kind):
        value = record.get(field, kind())
        if not isinstance(value, kind):
            raise BudgetConfigValidationError(f"budget {field} container is invalid")
        return value

    def objects(record, field, kind):
        value = container(record, field, kind)
        entries = value.values() if kind is dict else value
        if any(not isinstance(entry, dict) for entry in entries):
            raise BudgetConfigValidationError(f"budget {field} entries must be objects")
        return value.values() if kind is dict else value

    def tags(record, field):
        values = container(record, field, list)
        if any(not isinstance(tag, str) for tag in values):
            raise BudgetConfigValidationError(f"budget {field} entries must be text")

    def node(record):
        if isinstance(record.get("name"), (list, dict)):
            raise BudgetConfigValidationError("budget structure label must be text")
        tags(record, "tags")
        container(record, "tagRefs", dict)

    tags(cfg, "availableTags")
    container(cfg, "availableTagIds", dict)
    container(cfg, "tagHealthWarnings", list)
    merge_meta = container(cfg, "_mergeMeta", dict)
    for metadata in objects(merge_meta, "years", dict):
        container(metadata, "months", dict)
    for year in objects(cfg, "years", dict):
        container(year, "schemaTombstones", dict)
        for group in objects(year, "groups", list):
            node(group)
            for category in objects(group, "categories", list):
                node(category)
                for item in objects(category, "items", list):
                    node(item)
        for field in ("values", "staticValueMeta", "valueItemIds"):
            container(year, field, dict)
        if "valueItemIds" in year:
            _validate_budget_identity_map(year["valueItemIds"], "static value")
        for month in objects(year, "months", dict):
            container(month, "manualEntries", dict)
            objects(month, "manualEntryMeta", dict)
            identities = container(month, "manualEntryItemIds", dict)
            _validate_budget_identity_map(identities, "manual entry")
            objects(month, "imports", list)
            for tx in objects(month, "transactions", list):
                _validate_budget_optional_text_fields(tx, ("tag", "tagItemId"), "transaction", nullable=True)


def _prepare_budget_config_for_persistence(value, *, allow_legacy_repair=False):
    raw = config_store._strip_config_meta(value)
    if not isinstance(raw, dict):
        _validate_budget_config_for_persistence(raw)
    version = raw.get("schemaVersion")
    if "schemaVersion" in raw and (isinstance(version, bool) or version not in (1, 2)):
        raise BudgetConfigValidationError("budget schema version is unsupported")
    library_issues = validate_budget_library(raw, valid_timestamp=_budget_valid_timestamp)
    if library_issues:
        raise BudgetConfigValidationError(library_issues[0]["message"])
    if version == 2:
        candidate = _normalize_budget_warning_periods(value)
        _validate_budget_config_for_persistence(candidate)
    else:
        _validate_legacy_budget_traversal_shapes(raw)
        candidate = value
    normalized = _normalize_budget_config(candidate, apply_deletions=False)
    allow_repairs = (
        allow_legacy_repair
        and version in (None, 1)
        and config_store._strip_config_meta(normalized).get("schemaVersion") == 1
    )
    _validate_budget_config_for_persistence(normalized, allow_legacy_repair=allow_repairs)
    try:
        normalized = _reconcile_budget_financial_identities(normalized)
    except BudgetRowDeletionConflict as exc:
        raise BudgetCatalogMergeConflict("ambiguous Budget deletion evidence") from exc
    _validate_budget_config_for_persistence(
        normalized,
        allow_legacy_repair=allow_repairs,
    )
    return normalized


def _validate_budget_dataset_key(key: str, value: object) -> None:
    raw = config_store._strip_config_meta(value)
    if not isinstance(raw, dict):
        raise BudgetConfigValidationError("budget must be an object")
    if key == _BUDGET_KEY:
        if "_budgetDataset" in raw:
            raise BudgetConfigValidationError("preview cannot be saved as Current Budget")
        return
    identity = raw.get("_budgetDataset")
    if (
        not isinstance(identity, dict)
        or set(identity) != {"schemaVersion", "kind", "id", "sourceFingerprint", "createdAt"}
        or type(identity.get("schemaVersion")) is not int
        or identity["schemaVersion"] != 1
        or identity.get("kind") != "catalog-preview"
        or not isinstance(identity.get("id"), str)
        or _re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", identity["id"]) is None
        or not isinstance(identity.get("sourceFingerprint"), str)
        or _re.fullmatch(r"[a-f0-9]{64}", identity["sourceFingerprint"]) is None
        or not _budget_valid_timestamp(identity.get("createdAt"))
    ):
        raise BudgetConfigValidationError("budget preview identity is invalid")


def _budget_source_fingerprint(value: object) -> str:
    canonical = json.dumps(
        config_store._strip_config_meta(value), sort_keys=True, separators=(",", ":"), ensure_ascii=True
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _prepare_budget_user_config(key, value, *, stored=False):
    _validate_budget_dataset_key(key, value)
    try:
        json.dumps(value, allow_nan=False)
    except ValueError as exc:
        raise BudgetConfigValidationError("budget contains a non-finite number") from exc
    return _prepare_budget_config_for_persistence(value, allow_legacy_repair=stored)
