import json

from server.platform import config_store

_FILE_TIMESTAMP_FIELDS = ("fileTombstones", "fileAddedAt")


def _validate_tax_config(value: object) -> None:
    if not isinstance(value, dict):
        return
    if "analysisTombstones" in value:
        config_store._require_timestamp_map(value["analysisTombstones"], "tax.analysisTombstones")
    for analysis in value.get("analyses") or []:
        if not isinstance(analysis, dict):
            continue
        for field in _FILE_TIMESTAMP_FIELDS:
            if field in analysis:
                config_store._require_timestamp_map(analysis[field], f"tax.analyses.{field}")


def _without_removed_files(analysis: object) -> object:
    if not isinstance(analysis, dict) or not analysis.get("fileTombstones"):
        return analysis
    removed = analysis["fileTombstones"]
    added = analysis.get("fileAddedAt") or {}

    def is_member(name: object) -> bool:
        return name not in removed or config_store._timestamp_value(added.get(name)) > config_store._timestamp_value(
            removed[name]
        )

    return {
        **analysis,
        **{
            field: [name for name in analysis[field] if is_member(name)]
            for field in ("csvFiles", "pwcFiles")
            if isinstance(analysis.get(field), list)
        },
    }


def _apply_tax_removals(value: object) -> object:
    if not isinstance(value, dict) or not isinstance(value.get("analyses"), list):
        return value
    removed = value.get("analysisTombstones") or {}
    analyses = [
        _without_removed_files(analysis)
        for analysis in value["analyses"]
        if not isinstance(analysis, dict) or analysis.get("id") not in removed
    ]
    applied = {**value, "analyses": analyses}
    if value.get("activeId") in removed:
        applied["activeId"] = next((analysis.get("id") for analysis in analyses if isinstance(analysis, dict)), None)
    return applied


def _merge_unique_preserving_order(first, second):
    merged = []
    seen = set()
    for value in [*(first or []), *(second or [])]:
        marker = json.dumps(value, sort_keys=True, ensure_ascii=False) if isinstance(value, (dict, list)) else value
        if marker in seen:
            continue
        seen.add(marker)
        merged.append(config_store._json_clone(value))
    return merged


def _merge_tax_analysis(current, incoming, take_incoming_blob):
    if not isinstance(current, dict):
        return config_store._json_clone(incoming)
    if not isinstance(incoming, dict):
        return config_store._json_clone(current)
    merged = config_store._json_clone(current)
    for field, value in incoming.items():
        if field in {"csvFiles", "pwcFiles"}:
            lists = (value, current.get(field)) if take_incoming_blob else (current.get(field), value)
            merged[field] = _merge_unique_preserving_order(*lists)
        elif field in _FILE_TIMESTAMP_FIELDS:
            merged[field] = config_store._merge_timestamp_map(current.get(field), value)
        elif (
            field
            in {
                "jointSplitScheduleByYear",
                "pauschbetragAlreadyUsedByYear",
                "filingContextCompleteByYear",
            }
            and isinstance(current.get(field), dict)
            and isinstance(value, dict)
        ):
            by_year = config_store._json_clone(current.get(field))
            for year, year_value in value.items():
                by_year[year] = config_store._json_clone(year_value)
            merged[field] = by_year
        else:
            merged[field] = config_store._json_clone(value)
    return merged


def _merge_tax_configs(current, incoming):
    current_meta_blob = config_store._config_blob_meta(current)
    incoming_meta_blob = config_store._config_blob_meta(incoming)
    take_incoming_blob = config_store._should_take_incoming(current_meta_blob, incoming_meta_blob)
    current = config_store._strip_config_meta(current)
    incoming = config_store._strip_config_meta(incoming)
    if not isinstance(current, dict) or not isinstance(incoming, dict):
        return config_store._with_config_meta(
            incoming if take_incoming_blob else current, incoming_meta_blob if take_incoming_blob else current_meta_blob
        )

    merged = config_store._json_clone(current)
    for field, value in incoming.items():
        if field in {"analyses", "_meta"}:
            continue
        if field == "analysisTombstones":
            merged[field] = config_store._merge_timestamp_map(current.get(field), value)
            continue
        if field == "dismissed" and isinstance(current.get(field), list) and isinstance(value, list):
            merged[field] = _merge_unique_preserving_order(current.get(field), value)
        elif field not in current or take_incoming_blob:
            merged[field] = config_store._json_clone(value)

    current_analyses = current.get("analyses") if isinstance(current.get("analyses"), list) else []
    incoming_analyses = incoming.get("analyses") if isinstance(incoming.get("analyses"), list) else []
    by_id = {}
    order = []
    for analysis in current_analyses:
        key = analysis.get("id") if isinstance(analysis, dict) else None
        key = key or f"current:{len(order)}"
        by_id[key] = config_store._json_clone(analysis)
        order.append(key)
    for analysis in incoming_analyses:
        key = analysis.get("id") if isinstance(analysis, dict) else None
        key = key or f"incoming:{len(order)}"
        if key in by_id:
            by_id[key] = _merge_tax_analysis(by_id[key], analysis, take_incoming_blob)
        else:
            by_id[key] = config_store._json_clone(analysis)
            order.append(key)
    if current_analyses or incoming_analyses:
        merged["analyses"] = [by_id[key] for key in order]
    merged["_meta"] = incoming_meta_blob if take_incoming_blob else current_meta_blob
    return merged
