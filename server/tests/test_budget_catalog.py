from copy import deepcopy

import pytest

from server.features.budget.catalog import (
    BudgetCatalogMetadataConflict,
    merge_budget_catalog_year_metadata,
    validate_budget_catalog_metadata,
)


def fixture() -> dict:
    original = [
        {
            "id": "group",
            "name": "Synthetic plan",
            "type": "expense",
            "categories": [
                {
                    "id": "old-category",
                    "name": "Synthetic purpose",
                    "items": [
                        {"id": "item", "name": "Synthetic item"},
                    ],
                }
            ],
        }
    ]
    live = deepcopy(original)
    live[0].update({"planningGroup": "fixed_essentials", "catalogLabelMode": "default"})
    live[0]["categories"][0].update({"catalogId": "food.groceries", "catalogLabelMode": "default", "archived": True})
    return {
        "years": {
            "2020": {
                "groups": live,
                "financialOrder": ["item"],
                "catalogLineage": {
                    "schemaVersion": 1,
                    "catalogVersion": 1,
                    "mappingId": "synthetic-map",
                    "sourceGroups": original,
                    "assignments": [
                        {
                            "itemId": "item",
                            "sourceGroupId": "group",
                            "sourceCategoryId": "old-category",
                            "destinationGroupId": "group",
                            "destinationCategoryId": "new-category",
                            "catalogId": "food.groceries",
                        }
                    ],
                },
            }
        }
    }


def test_missing_metadata_is_legacy_compatible_and_valid_metadata_is_read_only() -> None:
    assert validate_budget_catalog_metadata({"years": {"2020": {"groups": []}}}) == []
    value = fixture()
    original = deepcopy(value)
    assert validate_budget_catalog_metadata(value) == []
    assert value == original


@pytest.mark.parametrize("purpose", ["leisure.outings", "transport.car", "transport.other", "transport.transport"])
def test_current_and_retained_transport_and_outings_library_references_are_valid(purpose: str) -> None:
    value = fixture()
    category = value["years"]["2020"]["groups"][0]["categories"][0]
    category.update({"catalogId": purpose, "libraryDefinitionId": f"builtin:category:{purpose}"})
    category["items"][0].update(
        {"catalogId": purpose, "catalogLabelMode": "default", "libraryDefinitionId": f"builtin:item:{purpose}"}
    )
    assert validate_budget_catalog_metadata(value) == []


@pytest.mark.parametrize(
    "labels",
    [
        None,
        {},
        {"en": "Rent"},
        {"en": "", "pt-BR": "Aluguel"},
        {"en": "Rent", "pt-BR": 1},
        {"en": "Rent", "pt-BR": "Aluguel", "de": "Miete"},
        {"en": "x" * 201, "pt-BR": "Aluguel"},
    ],
)
def test_localized_names_require_two_bounded_display_labels(labels: object) -> None:
    value = fixture()
    value["years"]["2020"]["groups"][0]["localizedNames"] = labels
    assert validate_budget_catalog_metadata(value)


def test_localized_names_are_valid_on_every_node_without_mutation() -> None:
    value = fixture()
    group = value["years"]["2020"]["groups"][0]
    for node in [group, group["categories"][0], group["categories"][0]["items"][0]]:
        node["localizedNames"] = {"en": "Synthetic label", "pt-BR": "Rótulo sintético"}
    before = deepcopy(value)
    assert validate_budget_catalog_metadata(value) == []
    assert value == before


@pytest.mark.parametrize(
    "field,value",
    [
        ("archived", 0),
        ("catalogId", []),
        ("catalogId", "salary"),
        ("catalogId", "income.salary"),
        ("catalogLabelMode", None),
    ],
)
def test_node_metadata_rejects_malformed_and_wrong_classification(field: str, value: object) -> None:
    config = fixture()
    config["years"]["2020"]["groups"][0]["categories"][0][field] = value
    assert validate_budget_catalog_metadata(config)


@pytest.mark.parametrize("value", [None, "income", "savings"])
def test_planning_group_never_reclassifies_money(value: object) -> None:
    config = fixture()
    config["years"]["2020"]["groups"][0]["planningGroup"] = value
    assert validate_budget_catalog_metadata(config)


@pytest.mark.parametrize("value", [None, ["item", "item"], [[]], [" item"]])
def test_financial_order_rejects_invalid_identities_without_throwing(value: object) -> None:
    config = fixture()
    config["years"]["2020"]["financialOrder"] = value
    assert validate_budget_catalog_metadata(config)


@pytest.mark.parametrize("value", [None, {}, {"schemaVersion": True}])
def test_invalid_lineage_is_typed(value: object) -> None:
    config = fixture()
    config["years"]["2020"]["catalogLineage"] = value
    assert validate_budget_catalog_metadata(config)


@pytest.mark.parametrize(
    "field,value",
    [
        ("itemId", "missing"),
        ("itemId", []),
        ("sourceCategoryId", "other"),
        ("destinationGroupId", "other"),
        ("destinationCategoryId", ""),
        ("catalogId", {}),
    ],
)
def test_lineage_must_account_for_each_original_once(field: str, value: object) -> None:
    config = fixture()
    config["years"]["2020"]["catalogLineage"]["assignments"][0][field] = value
    assert validate_budget_catalog_metadata(config)


def test_future_catalog_identity_falls_back_without_rejecting_or_rewriting_user_name() -> None:
    config = fixture()
    category = config["years"]["2020"]["groups"][0]["categories"][0]
    category["catalogId"] = "future.unknown"
    assert validate_budget_catalog_metadata(config) == []
    assert category["name"] == "Synthetic purpose"


def test_deleted_destination_does_not_invalidate_historical_lineage() -> None:
    config = fixture()
    config["years"]["2020"]["groups"] = []
    assert validate_budget_catalog_metadata(config) == []


def test_source_order_and_duplicate_assignments_cannot_be_reinterpreted() -> None:
    config = fixture()
    assignments = config["years"]["2020"]["catalogLineage"]["assignments"]
    assignments.append(deepcopy(assignments[0]))
    assert validate_budget_catalog_metadata(config)
    config = fixture()
    config["years"]["2020"]["financialOrder"] = ["other"]
    assert validate_budget_catalog_metadata(config)


def test_same_incarnation_merge_keeps_metadata_when_other_side_omits_it() -> None:
    year = fixture()["years"]["2020"]
    legacy = {"groups": []}
    for current, incoming in ((year, legacy), (legacy, year)):
        result = merge_budget_catalog_year_metadata(legacy, current, incoming)
        assert result["financialOrder"] == year["financialOrder"]
        assert result["catalogLineage"] == year["catalogLineage"]
        assert "financialOrder" not in legacy
    conflict = deepcopy(year)
    conflict["financialOrder"] = ["different"]
    with pytest.raises(BudgetCatalogMetadataConflict):
        merge_budget_catalog_year_metadata(year, year, conflict)


def test_immutable_baseline_comparison_does_not_alias_json_booleans_with_numbers() -> None:
    year = fixture()["years"]["2020"]
    year["catalogLineage"]["sourceGroups"][0]["archived"] = True
    conflict = deepcopy(year)
    conflict["catalogLineage"]["sourceGroups"][0]["archived"] = 1
    with pytest.raises(BudgetCatalogMetadataConflict):
        merge_budget_catalog_year_metadata(year, year, conflict)
