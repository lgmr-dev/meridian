import json

from server.platform import config_store


def _merge_unique_preserving_order(current, incoming):
    merged = []
    seen = set()
    for value in [*(current or []), *(incoming or [])]:
        marker = json.dumps(value, sort_keys=True, ensure_ascii=False) if isinstance(value, (dict, list)) else value
        if marker in seen:
            continue
        seen.add(marker)
        merged.append(config_store._json_clone(value))
    return merged


def _merge_tax_analysis(current, incoming):
    if not isinstance(current, dict):
        return config_store._json_clone(incoming)
    if not isinstance(incoming, dict):
        return config_store._json_clone(current)
    merged = config_store._json_clone(current)
    for field, value in incoming.items():
        if field in {"csvFiles", "pwcFiles"}:
            merged[field] = _merge_unique_preserving_order(current.get(field), value)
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
            by_id[key] = _merge_tax_analysis(by_id[key], analysis)
        else:
            by_id[key] = config_store._json_clone(analysis)
            order.append(key)
    if current_analyses or incoming_analyses:
        merged["analyses"] = [by_id[key] for key in order]
    merged["_meta"] = incoming_meta_blob
    return merged
