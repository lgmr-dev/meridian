from __future__ import annotations

import json
import re
from collections.abc import Callable
from copy import deepcopy

_EPOCH = "1970-01-01T00:00:00.000Z"
_KINDS = ("group", "category", "item")
_UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\Z")


class BudgetRowDeletionConflict(ValueError):
    pass


def _stable_id(value: object, *, nullable: bool = False) -> bool:
    return (nullable and value is None) or (isinstance(value, str) and bool(value.strip()) and value == value.strip())


def _observation_valid(value: object, *, row: bool, valid_timestamp: Callable) -> bool:
    fields = {"id", "kind", "parentId", "definitionId", "updatedAt"} if row else {"id", "itemId", "updatedAt"}
    return (
        isinstance(value, dict)
        and (set(value) in (fields, fields | {"alias"}) if row else set(value) == fields)
        and _stable_id(value["id"])
        and valid_timestamp(value["updatedAt"])
        and (
            value["kind"] in _KINDS
            and _stable_id(value["parentId"], nullable=True)
            and _stable_id(value["definitionId"], nullable=True)
            and (value["kind"] != "group" or value["parentId"] is None)
            and (
                "alias" not in value
                or (
                    isinstance(value["alias"], str) and bool(value["alias"].strip())
                    if value["kind"] == "item"
                    else value["alias"] is None
                )
            )
            if row
            else _stable_id(value["itemId"], nullable=True)
        )
    )


def _generation_valid(value: dict, valid_timestamp: Callable) -> bool:
    return (
        isinstance(value.get("year"), str)
        and re.fullmatch(r"[0-9]{4}", value["year"]) is not None
        and _stable_id(value.get("incarnationId"), nullable=True)
        and (
            value.get("incarnationCreatedAt") is None
            if value.get("incarnationId") is None
            else valid_timestamp(value.get("incarnationCreatedAt"))
        )
    )


def _validation_key(value: object) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(",", ":"))


def validate_budget_deletion_metadata(
    config: dict, *, valid_timestamp: Callable, tie_key: Callable | None = None
) -> list[dict]:
    issues: list[dict] = []
    tie_key = tie_key or _validation_key

    def add(path: str, message: str) -> None:
        issues.append({"code": "catalog_library", "path": path, "message": message, "repairable": False})

    def observations(value: object, path: str, *, row: bool) -> bool:
        if not isinstance(value, list):
            add(path, "Budget deletion observations must be an array")
            return False
        seen: set[str] = set()
        kinds: dict[str, str] = {}
        valid = True
        for index, record in enumerate(value):
            if not _observation_valid(record, row=row, valid_timestamp=valid_timestamp):
                add(f"{path}.{index}", "Budget deletion observation is invalid")
                valid = False
                continue
            key = tie_key(record)
            if key in seen or (row and record["id"] in kinds and kinds[record["id"]] != record["kind"]):
                add(f"{path}.{index}", "Budget deletion observations contain duplicate or conflicting identities")
                valid = False
            seen.add(key)
            if row:
                kinds[record["id"]] = record["kind"]
        return valid

    event_ids: set[str] = set()
    if "deletionEvents" in config:
        events = config["deletionEvents"]
        if not isinstance(events, list):
            add("deletionEvents", "Budget deletion events must be an array")
        else:
            for index, event in enumerate(events):
                path = f"deletionEvents.{index}"
                if (
                    not isinstance(event, dict)
                    or set(event) != {"id", "deletedAt", "scope", "contexts"}
                    or not isinstance(event.get("id"), str)
                    or not _UUID.fullmatch(event["id"])
                    or event["id"] in event_ids
                    or not valid_timestamp(event.get("deletedAt"))
                    or not isinstance(event.get("scope"), dict)
                    or not isinstance(event.get("contexts"), list)
                ):
                    add(path, "Budget deletion event is invalid or duplicated")
                    continue
                event_ids.add(event["id"])
                scope = event["scope"]
                if scope.get("kind") == "rows":
                    if (
                        set(scope) != {"kind", "year", "incarnationId", "incarnationCreatedAt", "targets"}
                        or not _generation_valid(scope, valid_timestamp)
                        or not isinstance(scope.get("targets"), list)
                        or not scope["targets"]
                    ):
                        add(f"{path}.scope", "Budget row-deletion scope is invalid")
                    else:
                        targets: set[str] = set()
                        for target in scope["targets"]:
                            if (
                                not isinstance(target, dict)
                                or set(target) != {"kind", "id"}
                                or target.get("kind") not in _KINDS
                                or not _stable_id(target.get("id"))
                                or target["id"] in targets
                            ):
                                add(f"{path}.scope.targets", "Budget deletion targets are invalid or duplicated")
                                continue
                            targets.add(target["id"])
                elif scope.get("kind") == "definition":
                    if (
                        set(scope) != {"kind", "definitionId"}
                        or not _stable_id(scope.get("definitionId"))
                        or not scope["definitionId"].startswith("custom:")
                    ):
                        add(f"{path}.scope", "Budget definition-deletion scope is invalid")
                else:
                    add(f"{path}.scope", "Budget deletion scope is invalid")
                context_years: set[str] = set()
                for ci, context in enumerate(event["contexts"]):
                    context_path = f"{path}.contexts.{ci}"
                    if (
                        not isinstance(context, dict)
                        or set(context)
                        != {
                            "year",
                            "incarnationId",
                            "incarnationCreatedAt",
                            "type",
                            "preserveRows",
                            "preserveTransactions",
                        }
                        or not _generation_valid(context, valid_timestamp)
                        or context.get("type") not in ("static", "dynamic")
                        or context["year"] in context_years
                    ):
                        add(context_path, "Budget deletion observation context is invalid or duplicated")
                        continue
                    context_years.add(context["year"])
                    observations(context["preserveRows"], f"{context_path}.preserveRows", row=True)
                    observations(context["preserveTransactions"], f"{context_path}.preserveTransactions", row=False)
                if scope.get("kind") == "rows" and (
                    len(event["contexts"]) != 1
                    or not isinstance(event["contexts"][0], dict)
                    or event["contexts"][0].get("year") != scope.get("year")
                    or not _same_generation(event["contexts"][0], scope)
                ):
                    add(f"{path}.contexts", "Budget row-deletion scope requires its exact generation context")
    years = config.get("years")
    for year, data in years.items() if isinstance(years, dict) else []:
        if not isinstance(data, dict):
            continue
        known_kinds: dict[str, str] = {}

        def register(identity: str, kind: str, path: str, known: dict = known_kinds) -> None:
            if identity in known and known[identity] != kind:
                add(path, "Budget deletion evidence disagrees with its row identity kind")
            known[identity] = kind

        def visit(node: object, kind: str, path: str = f"years.{year}.groups") -> None:
            if not isinstance(node, dict):
                return
            if _stable_id(node.get("id")):
                register(node["id"], kind, path)
            for field, child_kind in (("categories", "category"), ("items", "item")):
                children = node.get(field)
                if isinstance(children, list):
                    for child in children:
                        visit(child, child_kind)

        if isinstance(data.get("groups"), list):
            for group in data["groups"]:
                visit(group, "group")
        if "deletionRelations" in data:
            relations = data["deletionRelations"]
            path = f"years.{year}.deletionRelations"
            if (
                not isinstance(relations, dict)
                or set(relations) != {"version", "rows", "transactions"}
                or type(relations.get("version")) is not int
                or relations["version"] != 1
            ):
                add(path, "Budget deletion relations require version 1 and exact observation arrays")
            else:
                if observations(relations["rows"], f"{path}.rows", row=True):
                    for record in relations["rows"]:
                        register(record["id"], record["kind"], f"{path}.rows")
                observations(relations["transactions"], f"{path}.transactions", row=False)
        for event in config.get("deletionEvents", []) if isinstance(config.get("deletionEvents"), list) else []:
            if not isinstance(event, dict):
                continue
            scope = event.get("scope")
            if (
                isinstance(scope, dict)
                and scope.get("kind") == "rows"
                and scope.get("year") == year
                and _same_generation(scope, data)
            ):
                for target in scope.get("targets", []) if isinstance(scope.get("targets"), list) else []:
                    if isinstance(target, dict) and _stable_id(target.get("id")) and target.get("kind") in _KINDS:
                        register(target["id"], target["kind"], "deletionEvents.scope.targets")
            for context in event.get("contexts", []) if isinstance(event.get("contexts"), list) else []:
                if not isinstance(context, dict) or context.get("year") != year or not _same_generation(context, data):
                    continue
                for record in context.get("preserveRows", []) if isinstance(context.get("preserveRows"), list) else []:
                    if _observation_valid(record, row=True, valid_timestamp=valid_timestamp):
                        register(record["id"], record["kind"], "deletionEvents.contexts.preserveRows")
        barriers = data.get("rowDeletionTombstones")
        for identity, barrier in barriers.items() if isinstance(barriers, dict) else []:
            if not isinstance(barrier, dict) or "causeIds" not in barrier:
                continue
            causes = barrier["causeIds"]
            if (
                not isinstance(causes, list)
                or not causes
                or any(not isinstance(cause, str) or cause not in event_ids for cause in causes)
                or len(set(causes)) != len(causes)
            ):
                add(
                    f"years.{year}.rowDeletionTombstones.{identity}.causeIds",
                    "Budget deletion causes must reference distinct persisted events",
                )
    return issues


def _union_observations(sources: list[list[dict]], *, row: bool, tie_key: Callable) -> list[dict]:
    selected: dict[str, dict] = {}
    kinds: dict[str, str] = {}
    for records in sources:
        for record in records:
            if row:
                if record["id"] in kinds and kinds[record["id"]] != record["kind"]:
                    raise BudgetRowDeletionConflict("Conflicting Budget deletion relation kind")
                kinds[record["id"]] = record["kind"]
            selected[tie_key(record)] = deepcopy(record)
    return [selected[key] for key in sorted(selected)]


def capture_budget_deletion_relations(year: dict, *, tie_key: Callable, definition_id: Callable | None = None) -> dict:
    rows: list[dict] = []

    def visit(node: dict, kind: str, ancestors: list[dict], financial_type: str) -> None:
        if not isinstance(node.get("id"), str):
            return
        rows.append(
            {
                "id": node["id"],
                "kind": kind,
                "parentId": ancestors[-1]["id"] if ancestors else None,
                "definitionId": definition_id(node, kind, ancestors, financial_type)
                if definition_id
                else node.get("libraryDefinitionId"),
                "updatedAt": node.get("updatedAt") or _EPOCH,
                "alias": node.get("name") if kind == "item" else None,
            }
        )
        for category in node.get("categories") or []:
            visit(category, "category", [*ancestors, node], financial_type)
        for item in node.get("items") or []:
            visit(item, "item", [*ancestors, node], financial_type)

    for group in year.get("groups") or []:
        visit(group, "group", [], group.get("type"))
    transactions = (
        [
            {
                "id": tx["id"],
                "itemId": tx.get("tagItemId"),
                "updatedAt": tx.get("updatedAt")
                or tx.get("updated_at")
                or tx.get("last_modified_at")
                or tx.get("created")
                or _EPOCH,
            }
            for month in (year.get("months") or {}).values()
            for tx in month.get("transactions") or []
            if isinstance(tx.get("id"), str)
        ]
        if year.get("type") == "dynamic"
        else []
    )
    history = year.get("deletionRelations") or {}
    return {
        "version": 1,
        "rows": _union_observations([history.get("rows", []), rows], row=True, tie_key=tie_key),
        "transactions": _union_observations(
            [history.get("transactions", []), transactions], row=False, tie_key=tie_key
        ),
    }


def merge_budget_deletion_relations(
    *years: dict, selected_type: str, tie_key: Callable, definition_id: Callable | None = None
) -> dict:
    observed = [
        (year, capture_budget_deletion_relations(year, tie_key=tie_key, definition_id=definition_id)) for year in years
    ]
    return {
        "version": 1,
        "rows": _union_observations([relations["rows"] for _, relations in observed], row=True, tie_key=tie_key),
        "transactions": _union_observations(
            [relations["transactions"] for year, relations in observed if year.get("type") == selected_type],
            row=False,
            tie_key=tie_key,
        )
        if selected_type == "dynamic"
        else [],
    }


def _same_generation(left: dict, right: dict) -> bool:
    return left.get("incarnationId") == right.get("incarnationId") and left.get("incarnationCreatedAt") == right.get(
        "incarnationCreatedAt"
    )


def _relation_key(row: dict, tie_key: Callable) -> str:
    return tie_key({field: value for field, value in row.items() if field != "alias"})


def budget_deletion_event_closures(
    config: dict, year: str, data: dict, *, tie_key: Callable, definition_id: Callable | None = None
) -> list[dict]:
    relations = capture_budget_deletion_relations(data, tie_key=tie_key, definition_id=definition_id)
    closures: list[dict] = []
    for event in config.get("deletionEvents") or []:
        scope = event["scope"]
        if scope["kind"] == "rows" and (scope["year"] != year or not _same_generation(scope, data)):
            continue
        prior_contexts = [context for context in event["contexts"] if context["year"] == year]
        context = next((entry for entry in prior_contexts if _same_generation(entry, data)), None)
        if prior_contexts and context is None:
            continue
        preserved_rows = {_relation_key(row, tie_key) for row in (context or {}).get("preserveRows", [])}
        preserved_transactions = {tie_key(tx) for tx in (context or {}).get("preserveTransactions", [])}
        rows = {target["id"]: target["kind"] for target in scope.get("targets", [])}
        eligible = [row for row in relations["rows"] if _relation_key(row, tie_key) not in preserved_rows]
        changed = True
        while changed:
            changed = False
            for row in eligible:
                if (scope["kind"] == "definition" and row["definitionId"] == scope["definitionId"]) or row[
                    "parentId"
                ] in rows:
                    if row["id"] in rows and rows[row["id"]] != row["kind"]:
                        raise BudgetRowDeletionConflict("Conflicting Budget deletion row kind")
                    if row["id"] not in rows:
                        rows[row["id"]] = row["kind"]
                        changed = True
        transactions: dict[str, set[str]] = {}
        if context is None or context["type"] == data.get("type"):
            for tx in relations["transactions"]:
                if rows.get(tx["itemId"]) == "item" and tie_key(tx) not in preserved_transactions:
                    transactions.setdefault(tx["itemId"], set()).add(tx["id"])
        closures.append({"event": event, "rows": rows, "transactions": transactions})
    return closures


def assert_unambiguous_legacy_budget_deletion(
    data: dict,
    barriers: dict,
    *,
    definitions: dict | None = None,
    events: list[dict] | None = None,
    definition_id: Callable | None = None,
) -> None:
    relations = data.get("deletionRelations")
    if not relations:
        return
    legacy = {identity for identity, barrier in barriers.items() if not barrier.get("causeIds")}
    terminal_transactions = {
        identity for barrier in barriers.values() for identity in barrier.get("transactionIds", [])
    }
    current_rows: dict[str, dict] = {}

    def visit(node: dict, kind: str, ancestors: list[dict], financial_type: str) -> None:
        current_rows[node["id"]] = {
            "parentId": ancestors[-1]["id"] if ancestors else None,
            "definitionId": definition_id(node, kind, ancestors, financial_type)
            if definition_id
            else node.get("libraryDefinitionId"),
        }
        for category in node.get("categories") or []:
            visit(category, "category", [*ancestors, node], financial_type)
        for item in node.get("items") or []:
            visit(item, "item", [*ancestors, node], financial_type)

    for group in data.get("groups") or []:
        visit(group, "group", [], group.get("type"))
    event_definitions = {
        event["scope"].get("definitionId") for event in events or [] if event["scope"]["kind"] == "definition"
    }
    legacy_definitions = {
        identity
        for identity, definition in (definitions or {}).items()
        if definition.get("deletedAt") and identity not in event_definitions
    }
    for row in relations["rows"]:
        current = current_rows.get(row["id"])
        if current is None or row["id"] in barriers:
            continue
        if (
            (row["parentId"] in legacy or row["definitionId"] in legacy_definitions)
            and current["parentId"] not in legacy
            and current["definitionId"] not in legacy_definitions
        ):
            raise BudgetRowDeletionConflict("Historical Budget row or definition deletion scope is ambiguous")
    current_transactions = {
        tx["id"]: tx.get("tagItemId")
        for month in (data.get("months") or {}).values()
        for tx in month.get("transactions") or []
    }
    for tx in relations["transactions"]:
        if (
            tx["itemId"] in legacy
            and tx["id"] not in terminal_transactions
            and tx["id"] in current_transactions
            and current_transactions[tx["id"]] not in legacy
        ):
            raise BudgetRowDeletionConflict("Historical Budget transaction deletion scope is ambiguous")


def merge_budget_deletion_events(*sources: list[dict] | None, tie_key: Callable) -> list[dict]:
    events: dict[str, dict] = {}
    for source in sources:
        for event in source or []:
            previous = events.get(event["id"])
            if previous is not None and tie_key(previous) != tie_key(event):
                raise BudgetRowDeletionConflict("Conflicting immutable Budget deletion event")
            events[event["id"]] = deepcopy(event)
    return sorted(events.values(), key=tie_key)


def observe_budget_deletion_relations(
    config: dict, *sources: dict, tie_key: Callable, definition_id: Callable | None = None
) -> dict:
    next_config = deepcopy(config)
    compatible_sources = [
        source
        for source in sources
        if source.get("replacementId") == config.get("replacementId")
        and source.get("replacementCreatedAt") == config.get("replacementCreatedAt")
    ]
    events = merge_budget_deletion_events(
        config.get("deletionEvents"), *(source.get("deletionEvents") for source in compatible_sources), tie_key=tie_key
    )
    if events:
        next_config["deletionEvents"] = events
    for year, data in (next_config.get("years") or {}).items():
        prior_years = [(source.get("years") or {}).get(year) for source in compatible_sources]
        if len(prior_years) >= 2 and all(
            prior is not None and tie_key(prior) == tie_key(data) for prior in prior_years
        ):
            continue
        if "deletionRelations" not in data and len(prior_years) >= 2:
            current_observations = capture_budget_deletion_relations(data, tie_key=tie_key, definition_id=definition_id)
            if all(
                prior is not None
                and "deletionRelations" not in prior
                and _same_generation(prior, data)
                and capture_budget_deletion_relations(prior, tie_key=tie_key, definition_id=definition_id)
                == current_observations
                for prior in prior_years
            ):
                continue
        observed = [data]
        for source in compatible_sources:
            prior = (source.get("years") or {}).get(year)
            if prior and _same_generation(data, prior):
                observed.append(prior)
        data["deletionRelations"] = merge_budget_deletion_relations(
            *observed, selected_type=data.get("type"), tie_key=tie_key, definition_id=definition_id
        )
    return next_config


def _merge_record(prior: dict | None, record: dict, *, clock: Callable, tie_key: Callable) -> dict:
    if prior and prior["kind"] != record["kind"]:
        raise BudgetRowDeletionConflict("Conflicting Budget row deletion identity")
    winner = (
        record
        if prior is None or (clock(record["deletedAt"]), tie_key(record)) > (clock(prior["deletedAt"]), tie_key(prior))
        else prior
    )
    result = deepcopy(winner)
    if "alias" not in result:
        if "alias" in (prior or {}):
            result["alias"] = prior["alias"]
        elif "alias" in record:
            result["alias"] = record["alias"]
    if "causeIds" in (prior or {}) or "causeIds" in record:
        result["causeIds"] = sorted(
            set((prior or {}).get("causeIds", [])) | set(record.get("causeIds", [])), key=tie_key
        )
    if "transactionIds" in (prior or {}) or "transactionIds" in record:
        result["transactionIds"] = sorted(
            set((prior or {}).get("transactionIds", [])) | set(record.get("transactionIds", [])), key=tie_key
        )
    return result


def merge_budget_row_deletions(*sources: dict | None, clock: Callable, tie_key: Callable) -> dict:
    result: dict = {}
    for source in sources:
        for identity, record in (source or {}).items():
            result[identity] = _merge_record(result.get(identity), record, clock=clock, tie_key=tie_key)
    return result


def expand_budget_row_deletions(
    year: dict,
    barriers: dict | None,
    *,
    clock: Callable,
    tie_key: Callable,
    definitions: dict | None = None,
    definition_id: Callable | None = None,
) -> dict:
    result = merge_budget_row_deletions(barriers, clock=clock, tie_key=tie_key)

    def visit(node: dict, kind: str, inherited: dict | None, ancestors: list[dict], financial_type: str) -> None:
        own = result.get(node["id"])
        purpose = (
            definition_id(node, kind, ancestors, financial_type) if definition_id else node.get("libraryDefinitionId")
        )
        deleted_at = (definitions or {}).get(purpose, {}).get("deletedAt")
        sources = [
            record
            for record in (
                own if not (own or {}).get("causeIds") else None,
                inherited,
                {"deletedAt": deleted_at} if deleted_at else None,
            )
            if record
        ]
        if sources:
            latest = max(sources, key=lambda record: clock(record["deletedAt"]))
            record = {"kind": kind, "deletedAt": latest["deletedAt"]}
            if kind == "item":
                record["alias"] = node["name"]
            result[node["id"]] = _merge_record(own, record, clock=clock, tie_key=tie_key)
        barrier = result.get(node["id"])
        if (barrier or {}).get("causeIds"):
            barrier = None
        for category in node.get("categories") or []:
            visit(category, "category", barrier, [*ancestors, node], financial_type)
        for item in node.get("items") or []:
            visit(item, "item", barrier, [*ancestors, node], financial_type)

    for group in year.get("groups") or []:
        visit(group, "group", None, [], group.get("type"))
    return result


def apply_budget_deletion_barriers(
    config: dict, *, clock: Callable, tie_key: Callable, definition_id: Callable | None = None
) -> dict:
    definitions = {entry["id"]: entry for entry in (config.get("catalogLibrary") or {}).get("definitions", [])}
    for event in config.get("deletionEvents") or []:
        if event["scope"]["kind"] == "definition":
            definitions.pop(event["scope"]["definitionId"], None)
    for year, data in (config.get("years") or {}).items():
        observed_aliases: dict[str, set[str]] = {}
        for row in capture_budget_deletion_relations(data, tie_key=tie_key, definition_id=definition_id)["rows"]:
            if row["kind"] == "item" and isinstance(row.get("alias"), str):
                observed_aliases.setdefault(row["id"], set()).add(row["alias"])
        barriers = expand_budget_row_deletions(
            data,
            data.get("rowDeletionTombstones"),
            clock=clock,
            tie_key=tie_key,
            definitions=definitions,
            definition_id=definition_id,
        )
        for closure in budget_deletion_event_closures(config, year, data, tie_key=tie_key, definition_id=definition_id):
            event = closure["event"]
            for identity, kind in closure["rows"].items():
                record = {"kind": kind, "deletedAt": event["deletedAt"], "causeIds": [event["id"]]}
                if kind == "item":
                    record["transactionIds"] = sorted(closure["transactions"].get(identity, set()), key=tie_key)
                barriers[identity] = _merge_record(barriers.get(identity), record, clock=clock, tie_key=tie_key)
        for identity, barrier in barriers.items():
            if barrier.get("causeIds") and observed_aliases.get(identity):
                barrier["alias"] = max(observed_aliases[identity], key=tie_key)
        assert_unambiguous_legacy_budget_deletion(
            data, barriers, definitions=definitions, events=config.get("deletionEvents"), definition_id=definition_id
        )
        if data.get("type") == "static":
            for barrier in barriers.values():
                if barrier["kind"] == "item":
                    barrier["transactionIds"] = []
        if not barriers:
            continue
        data["rowDeletionTombstones"] = barriers
        items = {identity for identity, entry in barriers.items() if entry["kind"] == "item"}
        for month in (data.get("months") or {}).values():
            for transaction in month.get("transactions", []):
                identity = transaction.get("tagItemId")
                if identity in items and not barriers[identity].get("causeIds") and transaction.get("id"):
                    barrier = barriers[identity]
                    barrier["transactionIds"] = sorted(
                        set(barrier.get("transactionIds", [])) | {transaction["id"]}, key=tie_key
                    )
        transactions = {identity for entry in barriers.values() for identity in entry.get("transactionIds", [])}
        data["groups"] = [group for group in data.get("groups", []) if group["id"] not in barriers]
        for group in data["groups"]:
            group["categories"] = [
                category for category in group.get("categories", []) if category["id"] not in barriers
            ]
            for category in group["categories"]:
                category["items"] = [item for item in category.get("items", []) if item["id"] not in barriers]
        for label, identity in list((data.get("valueItemIds") or {}).items()):
            if identity in items:
                for key in ("values", "valueItemIds", "staticValueMeta"):
                    data.get(key, {}).pop(label, None)
        for month in (data.get("months") or {}).values():
            month["transactions"] = [
                tx
                for tx in month.get("transactions", [])
                if tx.get("tagItemId") not in items and tx.get("id") not in transactions
            ]
            for label, identity in list((month.get("manualEntryItemIds") or {}).items()):
                if identity in items:
                    for key in ("manualEntries", "manualEntryItemIds", "manualEntryMeta"):
                        month.get(key, {}).pop(label, None)
        if isinstance(config.get("tagHealthWarnings"), list):
            aliases = {
                entry["alias"]
                for entry in barriers.values()
                if entry["kind"] == "item" and isinstance(entry.get("alias"), str)
            }
            aliases.update(alias for identity in items for alias in observed_aliases.get(identity, set()))
            config["tagHealthWarnings"] = [
                warning
                for warning in config["tagHealthWarnings"]
                if str(warning.get("year")) != year
                or (warning.get("targetItem") not in aliases and warning.get("legacyTag") not in aliases)
            ]
    return config
