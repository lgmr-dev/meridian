from __future__ import annotations

import re
from collections.abc import Callable
from copy import deepcopy

from server.features.budget.deletion import validate_budget_deletion_metadata

_CONCEPT_ID = re.compile(r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+\Z")
_PURPOSE_SECTIONS = {
    "housing",
    "utilities",
    "technology",
    "food",
    "transport",
    "health",
    "personal",
    "education",
    "family",
    "pets",
    "leisure",
    "insurance",
    "services",
    "financial",
    "giving",
    "income",
}
_PLANNING_TYPES = {
    "fixed_essentials": "expense",
    "variable_essentials": "expense",
    "non_monthly_essentials": "expense",
    "discretionary": "discretionary",
    "income": "income",
}
_LIBRARY_GROUP_TYPES = {**_PLANNING_TYPES, "expenses": "expense"}
_LIBRARY_CATALOG_IDS = frozenset(
    {
        "housing.rent_building_fees",
        "utilities.household",
        "technology.electronics",
        "food.eating_out",
        "transport.transport",
        "education.education",
        "family.support_care",
        "leisure.leisure",
        "leisure.outings",
        "giving.gifts_donations",
        "financial.costs",
        "income.business_freelance",
        "income.benefits_support",
        "income.other",
        "housing.rent",
        "housing.building_fees",
        "housing.maintenance",
        "housing.domestic_services",
        "housing.household_goods",
        "utilities.electricity",
        "utilities.gas_heating",
        "utilities.water_sewer",
        "utilities.waste",
        "utilities.broadcasting",
        "technology.internet",
        "technology.phone",
        "technology.cloud",
        "technology.software",
        "food.groceries",
        "food.work_meals",
        "food.dining_out",
        "transport.car",
        "transport.other",
        "health.wellbeing",
        "personal.clothing",
        "personal.care",
        "education.tuition",
        "education.training",
        "education.materials",
        "family.children",
        "family.dependent_care",
        "family.support",
        "family.support_payments",
        "pets.general",
        "leisure.entertainment",
        "leisure.travel",
        "insurance.general",
        "services.taxes",
        "services.documents",
        "services.legal",
        "services.accounting",
        "services.financial_advice",
        "financial.bank_card_fees",
        "financial.interest_charges",
        "giving.gifts",
        "giving.donations",
        "income.salary",
        "income.self_employment",
        "income.business",
        "income.rent",
        "income.dividends",
        "income.interest",
        "income.retirement",
        "income.benefits",
        "income.support",
    }
)
_LIBRARY_CUSTOM_ID = re.compile(r"custom:[A-Za-z0-9][A-Za-z0-9._:-]{0,159}\Z")
_LIBRARY_FIELDS = {
    "id",
    "kind",
    "name",
    "type",
    "localizedNames",
    "updatedAt",
    "retired",
    "originKey",
    "financialType",
    "deletedAt",
}


def _library_name(value: object) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= 200
        and value == value.strip()
        and re.search(r"[\x00-\x1f\x7f]", value) is None
    )


def budget_library_observation_id(
    node: dict,
    kind: str,
    ancestors: list[dict],
    financial_type: str,
    *,
    legacy_id: Callable,
    encode_json: Callable,
    definitions: dict | None = None,
) -> str:
    if node.get("libraryDefinitionId"):
        return node["libraryDefinitionId"]
    purpose = node.get("planningGroup") if kind == "group" else node.get("catalogId")
    known = purpose in (_LIBRARY_GROUP_TYPES if kind == "group" else _LIBRARY_CATALOG_IDS)
    if node.get("catalogLabelMode") == "default" and known:
        return f"builtin:{kind}:{purpose}"
    parents = [
        ["catalog", ancestor["catalogId"]]
        if ancestor.get("catalogId")
        else ["planning", ancestor["planningGroup"]]
        if ancestor.get("planningGroup")
        else ["custom", ancestor.get("name")]
        for ancestor in ancestors
    ]
    origin = encode_json([kind, financial_type, *parents, node.get("name")])
    encoded = origin.encode("utf-16-le", errors="surrogatepass")
    reverse = b"".join(encoded[index : index + 2] for index in range(len(encoded) - 2, -1, -2)).decode(
        "utf-16-le", errors="surrogatepass"
    )
    identity = f"custom:{legacy_id('library', origin)}:{legacy_id('key', reverse)}"
    existing = (definitions or {}).get(identity)
    if existing is not None and existing.get("originKey") != origin:
        raise BudgetCatalogMetadataConflict("Conflicting Budget library origin identity")
    return identity


def validate_budget_library(config: dict, *, valid_timestamp: Callable[[object], bool]) -> list[dict[str, object]]:
    issues: list[dict[str, object]] = []
    definitions: dict[str, dict] = {}

    def add(path: str, message: str) -> None:
        issues.append({"code": "catalog_library", "path": path, "message": message, "repairable": False})

    if "catalogLibrary" in config:
        library = config["catalogLibrary"]
        if (
            not isinstance(library, dict)
            or isinstance(library.get("version"), bool)
            or library.get("version") != 1
            or set(library) != {"version", "definitions"}
            or not isinstance(library.get("definitions"), list)
            or len(library["definitions"]) > 2000
        ):
            add("catalogLibrary", "Budget library requires version 1 and at most 2000 definitions")
        else:
            for index, definition in enumerate(library["definitions"]):
                path = f"catalogLibrary.definitions.{index}"
                if (
                    not isinstance(definition, dict)
                    or set(definition) - _LIBRARY_FIELDS
                    or not isinstance(definition.get("id"), str)
                    or _LIBRARY_CUSTOM_ID.fullmatch(definition["id"]) is None
                    or definition.get("kind") not in ("group", "category", "item")
                    or not (
                        isinstance(definition.get("name"), str) and bool(definition["name"].strip())
                        if "originKey" in definition
                        else _library_name(definition.get("name"))
                    )
                    or not valid_timestamp(definition.get("updatedAt"))
                    or (
                        definition.get("type") not in ("income", "expense", "discretionary", "savings")
                        if definition.get("kind") == "group"
                        else "type" in definition
                    )
                    or ("retired" in definition and not isinstance(definition["retired"], bool))
                    or (
                        "financialType" in definition
                        and (
                            definition["financialType"] not in ("income", "expense")
                            or (
                                definition.get("type")
                                and ("income" if definition["type"] == "income" else "expense")
                                != definition["financialType"]
                            )
                        )
                    )
                    or (
                        "deletedAt" in definition
                        and (not valid_timestamp(definition["deletedAt"]) or definition.get("retired") is not True)
                    )
                    or (
                        "originKey" in definition
                        and (not isinstance(definition["originKey"], str) or not definition["originKey"].strip())
                    )
                    or definition["id"] in definitions
                ):
                    add(path, "Budget custom definition is invalid or duplicated")
                    continue
                if "localizedNames" in definition:
                    labels = definition["localizedNames"]

                    def valid_label(label: object, legacy: bool = "originKey" in definition) -> bool:
                        if legacy:
                            return isinstance(label, str) and bool(label.strip()) and len(label) <= 200
                        return _library_name(label)

                    if (
                        not isinstance(labels, dict)
                        or set(labels) != {"en", "pt-BR"}
                        or not all(valid_label(label) for label in labels.values())
                    ):
                        add(
                            f"{path}.localizedNames",
                            "Budget library labels require bounded English and Portuguese names",
                        )
                        continue
                definitions[definition["id"]] = definition

    def node(value: object, kind: str, financial_type: object, path: str, row_deletions: dict) -> None:
        if not isinstance(value, dict):
            return
        barrier = row_deletions.get(value.get("id")) if isinstance(value.get("id"), str) else None
        if isinstance(barrier, dict) and barrier.get("kind") != kind:
            add(f"{path}.id", "Budget row deletion kind must match its live identity")
        if "tableHidden" in value and not isinstance(value["tableHidden"], bool):
            add(f"{path}.tableHidden", "Budget table visibility must be boolean")
        if "libraryDefinitionId" not in value:
            return
        ref = value["libraryDefinitionId"]
        valid = False
        if isinstance(ref, str):
            if ref in definitions:
                definition = definitions[ref]
                purpose_type = definition.get("financialType")
                if not purpose_type and definition.get("type"):
                    purpose_type = "income" if definition["type"] == "income" else "expense"
                valid = not purpose_type or purpose_type == ("income" if financial_type == "income" else "expense")
            elif ref.startswith("builtin:"):
                parts = ref.split(":")
                if len(parts) == 3:
                    _, source_kind, identity = parts
                    valid = (
                        identity in _LIBRARY_GROUP_TYPES
                        and (_LIBRARY_GROUP_TYPES[identity] == "income") == (financial_type == "income")
                        if source_kind == "group"
                        else source_kind in ("category", "item")
                        and identity in _LIBRARY_CATALOG_IDS
                        and identity.startswith("income.") == (financial_type == "income")
                    )
        if not valid:
            add(
                f"{path}.libraryDefinitionId",
                "Budget library reference must resolve to a compatible financial purpose",
            )

    years = config.get("years")
    for year, data in years.items() if isinstance(years, dict) else []:
        row_deletions = data.get("rowDeletionTombstones") if isinstance(data, dict) else None
        if not isinstance(row_deletions, dict):
            row_deletions = {}
        if isinstance(data, dict) and "rowDeletionTombstones" in data:
            barriers = data["rowDeletionTombstones"]
            if not isinstance(barriers, dict):
                add(f"years.{year}.rowDeletionTombstones", "Budget row deletions require an identity map")
            else:
                for identity, barrier in barriers.items():
                    if (
                        not isinstance(identity, str)
                        or not identity.strip()
                        or identity != identity.strip()
                        or not isinstance(barrier, dict)
                        or set(barrier) - {"kind", "deletedAt", "alias", "transactionIds", "causeIds"}
                        or barrier.get("kind") not in ("group", "category", "item")
                        or not valid_timestamp(barrier.get("deletedAt"))
                        or (
                            "alias" in barrier
                            and (
                                barrier["kind"] != "item"
                                or not isinstance(barrier["alias"], str)
                                or not barrier["alias"].strip()
                            )
                        )
                        or (
                            "transactionIds" in barrier
                            and (
                                barrier["kind"] != "item"
                                or not isinstance(barrier["transactionIds"], list)
                                or any(
                                    not isinstance(value, str) or not value.strip() or value != value.strip()
                                    for value in barrier["transactionIds"]
                                )
                                or len(set(barrier["transactionIds"])) != len(barrier["transactionIds"])
                            )
                        )
                    ):
                        add(f"years.{year}.rowDeletionTombstones.{identity}", "Budget row deletion is invalid")
        groups = data.get("groups") if isinstance(data, dict) else None
        for gi, group in enumerate(groups if isinstance(groups, list) else []):
            path = f"years.{year}.groups.{gi}"
            financial_type = group.get("type") if isinstance(group, dict) else None
            node(group, "group", financial_type, path, row_deletions)
            categories = group.get("categories") if isinstance(group, dict) else None
            for ci, category in enumerate(categories if isinstance(categories, list) else []):
                category_path = f"{path}.categories.{ci}"
                node(category, "category", financial_type, category_path, row_deletions)
                items = category.get("items") if isinstance(category, dict) else None
                for ii, item in enumerate(items if isinstance(items, list) else []):
                    node(item, "item", financial_type, f"{category_path}.items.{ii}", row_deletions)
    issues.extend(validate_budget_deletion_metadata(config, valid_timestamp=valid_timestamp))
    return issues


class BudgetCatalogMetadataConflict(ValueError):
    pass


def _same_json(left: object, right: object) -> bool:
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(_same_json(left[key], right[key]) for key in left)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(_same_json(a, b) for a, b in zip(left, right, strict=True))
    return left == right


def merge_budget_catalog_year_metadata(selected: dict, current: dict, incoming: dict) -> dict:
    result = dict(selected)
    for key in ("financialOrder", "catalogLineage"):
        left, right = key in current, key in incoming
        if left and right and not _same_json(current[key], incoming[key]):
            raise BudgetCatalogMetadataConflict("Conflicting immutable Budget catalog baseline")
        if left or right:
            result[key] = deepcopy(current[key] if left else incoming[key])
    return result


def capture_budget_financial_baselines(config: dict, *, mapping_id: str) -> dict:
    result = deepcopy(config)
    for year in result["years"].values():
        if "catalogLineage" in year:
            continue
        assignments = [
            {
                "itemId": item["id"],
                "sourceGroupId": group["id"],
                "sourceCategoryId": category["id"],
                "destinationGroupId": group["id"],
                "destinationCategoryId": category["id"],
                "catalogId": None,
            }
            for group in year["groups"]
            for category in group["categories"]
            for item in category["items"]
        ]
        order = [row["itemId"] for row in assignments]
        if "financialOrder" in year and year["financialOrder"] != order:
            raise BudgetCatalogMetadataConflict("Cannot infer grouping for an existing financial order")
        year["financialOrder"] = order
        year["catalogLineage"] = {
            "schemaVersion": 1,
            "catalogVersion": 1,
            "mappingId": mapping_id,
            "sourceGroups": deepcopy(year["groups"]),
            "assignments": assignments,
        }
    return result


def _stable_id(value: object) -> bool:
    return isinstance(value, str) and bool(value) and value == value.strip()


def _concept_id(value: object) -> bool:
    return isinstance(value, str) and _CONCEPT_ID.fullmatch(value) is not None


def validate_budget_catalog_metadata(config: object) -> list[dict[str, object]]:
    issues: list[dict[str, object]] = []
    library = config.get("catalogLibrary") if isinstance(config, dict) else None
    definitions = library.get("definitions") if isinstance(library, dict) else None
    library_definitions = (
        {entry["id"]: entry for entry in definitions if isinstance(entry, dict) and isinstance(entry.get("id"), str)}
        if isinstance(definitions, list)
        else {}
    )

    def add(path: str, message: str) -> None:
        issues.append({"code": "catalog_metadata", "path": path, "message": message, "repairable": False})

    def node_metadata(node: object, path: str, kind: str, financial_type: object) -> None:
        if not isinstance(node, dict):
            return
        if "archived" in node and not isinstance(node["archived"], bool):
            add(f"{path}.archived", "Budget archive state must be boolean")
        if "localizedNames" in node:
            labels = node["localizedNames"]
            ref = node.get("libraryDefinitionId")
            definition = library_definitions.get(ref) if isinstance(ref, str) else None
            legacy_display = (
                isinstance(definition, dict)
                and definition["id"].startswith("custom:")
                and isinstance(definition.get("originKey"), str)
                and bool(definition["originKey"].strip())
                and isinstance(labels, dict)
                and labels.get("en") == definition.get("name")
                and labels.get("pt-BR") == definition.get("name")
            )
            if (
                not isinstance(labels, dict)
                or set(labels) != {"en", "pt-BR"}
                or not all(
                    isinstance(label, str) and bool(label.strip()) and (len(label) <= 200 or legacy_display)
                    for label in labels.values()
                )
            ):
                add(
                    f"{path}.localizedNames",
                    "Budget display names require English and Portuguese labels of 1–200 characters",
                )
        has_catalog = "catalogId" in node
        has_planning = "planningGroup" in node
        catalog_id = node.get("catalogId")
        if has_catalog and (not _concept_id(catalog_id) or kind == "group"):
            add(f"{path}.catalogId", "Budget catalog identity is invalid")
        section = catalog_id.split(".")[0] if isinstance(catalog_id, str) else ""
        if (
            has_catalog
            and section in _PURPOSE_SECTIONS
            and financial_type is not None
            and (section == "income") != (financial_type == "income")
        ):
            add(f"{path}.catalogId", "Budget catalog purpose must retain income/spending classification")
        planning_group = node.get("planningGroup")
        if has_planning and (
            kind != "group"
            or not isinstance(planning_group, str)
            or planning_group not in _PLANNING_TYPES
            or _PLANNING_TYPES[planning_group] != financial_type
        ):
            add(f"{path}.planningGroup", "Budget planning group must retain financial classification")
        if (has_catalog or has_planning) != ("catalogLabelMode" in node) or (
            "catalogLabelMode" in node and node["catalogLabelMode"] not in ("default", "custom")
        ):
            add(f"{path}.catalogLabelMode", "Budget catalog labels require an explicit default/custom mode")

    years = config.get("years") if isinstance(config, dict) else None
    for year, year_data in years.items() if isinstance(years, dict) else []:
        if not isinstance(year_data, dict):
            continue
        path = f"years.{year}"
        groups = year_data.get("groups")
        for gi, group in enumerate(groups if isinstance(groups, list) else []):
            financial_type = group.get("type") if isinstance(group, dict) else None
            node_metadata(group, f"{path}.groups.{gi}", "group", financial_type)
            categories = group.get("categories") if isinstance(group, dict) else None
            for ci, category in enumerate(categories if isinstance(categories, list) else []):
                node_metadata(category, f"{path}.groups.{gi}.categories.{ci}", "category", financial_type)
                items = category.get("items") if isinstance(category, dict) else None
                for ii, item in enumerate(items if isinstance(items, list) else []):
                    node_metadata(item, f"{path}.groups.{gi}.categories.{ci}.items.{ii}", "item", financial_type)
        order = year_data.get("financialOrder")
        if "financialOrder" in year_data and (
            not isinstance(order, list)
            or any(not _stable_id(value) for value in order)
            or len(set(order)) != len(order)
        ):
            add(f"{path}.financialOrder", "Budget financial order requires unique stable source IDs")
        if "catalogLineage" not in year_data:
            continue
        lineage = year_data["catalogLineage"]
        if (
            not isinstance(lineage, dict)
            or isinstance(lineage.get("schemaVersion"), bool)
            or lineage.get("schemaVersion") != 1
            or isinstance(lineage.get("catalogVersion"), bool)
            or lineage.get("catalogVersion") != 1
            or not _stable_id(lineage.get("mappingId"))
            or not isinstance(lineage.get("sourceGroups"), list)
            or not isinstance(lineage.get("assignments"), list)
            or not isinstance(order, list)
        ):
            add(f"{path}.catalogLineage", "Budget catalog lineage is invalid")
            continue
        originals: dict[str, tuple[str, str]] = {}
        ids: set[str] = set()
        valid = True

        def source_node(node: object, seen_ids: set[str] = ids) -> bool:
            nonlocal valid
            if (
                not isinstance(node, dict)
                or not _stable_id(node.get("id"))
                or node["id"] in seen_ids
                or not isinstance(node.get("name"), str)
                or not node["name"].strip()
            ):
                valid = False
                return False
            seen_ids.add(node["id"])
            return True

        for group in lineage["sourceGroups"]:
            if (
                not source_node(group)
                or group.get("type") not in ("income", "expense", "discretionary", "savings")
                or not isinstance(group.get("categories"), list)
            ):
                valid = False
                continue
            for category in group["categories"]:
                if not source_node(category) or not isinstance(category.get("items"), list):
                    valid = False
                    continue
                for item in category["items"]:
                    if source_node(item):
                        originals[item["id"]] = (group["id"], category["id"])
        mapped: set[str] = set()
        for row in lineage["assignments"]:
            item_id = row.get("itemId") if isinstance(row, dict) else None
            source = originals.get(item_id) if isinstance(item_id, str) else None
            if (
                not source
                or item_id in mapped
                or source[0] != row.get("sourceGroupId")
                or source[1] != row.get("sourceCategoryId")
                or row.get("destinationGroupId") != source[0]
                or not _stable_id(row.get("destinationCategoryId"))
                or "catalogId" not in row
                or (row["catalogId"] is not None and not _concept_id(row["catalogId"]))
            ):
                valid = False
                continue
            mapped.add(item_id)
        if len(mapped) != len(originals) or list(originals) != order:
            valid = False
        if not valid:
            add(f"{path}.catalogLineage", "Budget catalog lineage must represent every source item exactly once")
    return issues
