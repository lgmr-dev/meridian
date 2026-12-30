from __future__ import annotations

import json
import re
from copy import deepcopy
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.budget import config as budget_config
from server.features.budget.catalog import _LIBRARY_CATALOG_IDS, validate_budget_library
from server.platform import runtime

STAMP = "2000-01-01T00:00:00.000Z"
ROOT = Path(__file__).resolve().parents[2]
VECTORS = json.loads((ROOT / "tests/fixtures/budget_library_merge.json").read_text(encoding="utf-8"))


def definition(**overrides: object) -> dict:
    return {"id": "custom:item", "kind": "item", "name": "Synthetic item", "updatedAt": STAMP, **overrides}


def config() -> dict:
    return {
        "schemaVersion": 2,
        "baseCurrency": "EUR",
        "decimals": 2,
        "availableTags": [],
        "fxRates": {},
        "fxRatesByDate": {},
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "tagHealthWarnings": [],
        "years": {
            "2020": {
                "type": "static",
                "groups": [
                    {
                        "id": "g",
                        "name": "Expenses",
                        "type": "expense",
                        "updatedAt": STAMP,
                        "categories": [
                            {
                                "id": "c",
                                "name": "Purpose",
                                "updatedAt": STAMP,
                                "items": [{"id": "i", "name": "Source alias", "updatedAt": STAMP}],
                            }
                        ],
                    }
                ],
                "values": {"Source alias": [-12] + [0] * 11},
                "valueItemIds": {"Source alias": "i"},
                "staticValueMeta": {"Source alias": [STAMP] + [None] * 11},
            }
        },
    }


def item(value: dict) -> dict:
    return value["years"]["2020"]["groups"][0]["categories"][0]["items"][0]


def issues(value: dict) -> list[dict]:
    return validate_budget_library(value, valid_timestamp=budget_config._budget_valid_timestamp)


def test_absent_library_retains_legacy_exact_v2_and_readonly_validation() -> None:
    value = config()
    original = deepcopy(value)
    budget_config._validate_budget_config_for_persistence(value)
    assert value == original
    assert "catalogLibrary" not in budget_config._merge_budget_configs(value, value)


def test_equivalent_savings_normalization_detaches_only_the_matching_group_reference() -> None:
    value = config()
    value["catalogLibrary"] = {"version": 1, "definitions": [definition(kind="group", type="savings")]}
    value["years"]["2020"]["groups"][0].update({"type": "savings", "libraryDefinitionId": "custom:item"})
    before = deepcopy(value)
    normalized = budget_config._prepare_budget_config_for_persistence(value)
    group = normalized["years"]["2020"]["groups"][0]
    assert group["type"] == "expense"
    assert "libraryDefinitionId" not in group
    assert normalized["catalogLibrary"] == before["catalogLibrary"]
    assert normalized["years"]["2020"]["values"] == before["years"]["2020"]["values"]
    item(value)["libraryDefinitionId"] = "custom:unknown"
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(value)


def test_retired_and_hidden_reference_preserves_all_recorded_values() -> None:
    value = config()
    value["catalogLibrary"] = {"version": 1, "definitions": [definition(retired=True)]}
    item(value).update({"libraryDefinitionId": "custom:item", "tableHidden": True})
    original = deepcopy(value)
    budget_config._validate_budget_config_for_persistence(value)
    merged = budget_config._merge_budget_configs(value, value)
    for field in ("values", "valueItemIds", "staticValueMeta"):
        assert merged["years"]["2020"][field] == value["years"]["2020"][field]
    assert item(merged)["tableHidden"] is True
    assert item(merged)["libraryDefinitionId"] == "custom:item"
    assert value == original


def test_builtin_vocabulary_matches_frontend_catalog_and_preserves_classification() -> None:
    source = (ROOT / "src/features/budget/catalogMessages.js").read_text(encoding="utf-8")
    shipped = set(re.findall(r'^    "([a-z_]+\.[a-z_]+)",$', source, re.MULTILINE))
    shipped = {identity for identity in shipped if not identity.startswith("planning.")}
    assert shipped == _LIBRARY_CATALOG_IDS
    for identity in shipped:
        for kind in ("category", "item"):
            value = config()
            group = value["years"]["2020"]["groups"][0]
            group["type"] = "income" if identity.startswith("income.") else "expense"
            node = item(value) if kind == "item" else group["categories"][0]
            node["libraryDefinitionId"] = f"builtin:{kind}:{identity}"
            assert issues(value) == []
    for identity, financial_type in (
        ("income", "income"),
        ("expenses", "expense"),
        ("fixed_essentials", "expense"),
        ("variable_essentials", "expense"),
        ("non_monthly_essentials", "expense"),
        ("discretionary", "discretionary"),
    ):
        value = config()
        value["years"]["2020"]["groups"][0].update(
            {
                "type": financial_type,
                "libraryDefinitionId": f"builtin:group:{identity}",
            }
        )
        assert issues(value) == []


@pytest.mark.parametrize(
    "library",
    [
        None,
        [],
        {},
        {"version": True, "definitions": []},
        {"version": 2, "definitions": []},
        {"version": 1, "definitions": [], "extra": True},
        {"version": 1, "definitions": None},
        {"version": 1, "definitions": [definition(id=f"custom:{index}") for index in range(2001)]},
    ],
)
def test_rejects_malformed_or_unbounded_library(library: object) -> None:
    assert issues({**config(), "catalogLibrary": library})


@pytest.mark.parametrize(
    "entry",
    [
        None,
        [],
        definition(id="builtin:item:food.groceries"),
        definition(id="custom:"),
        definition(id="custom:a/b"),
        definition(id="custom:" + "a" * 161),
        definition(kind=[]),
        definition(kind="unknown"),
        definition(name=""),
        definition(name=" Label "),
        definition(name="New\nline"),
        definition(name="😀" * 201),
        definition(retired=1),
        definition(financialType="discretionary"),
        definition(financialType=[]),
        definition(kind="group", type="income", financialType="expense"),
        definition(deletedAt=STAMP),
        definition(deletedAt=STAMP, retired=False),
        definition(deletedAt=True, retired=True),
        definition(updatedAt=True),
        definition(updatedAt="2100-01-01T00:00:00Z"),
        definition(type="expense"),
        definition(kind="group"),
        definition(kind="group", type="unknown"),
        definition(localizedNames={"en": "Only"}),
        definition(localizedNames={"en": "A", "pt-BR": "B", "de": "C"}),
        definition(localizedNames={"en": "😀" * 201, "pt-BR": "B"}),
        definition(originKey=""),
        definition(originKey=[]),
        definition(unexpected=True),
    ],
)
def test_rejects_malformed_definition(entry: object) -> None:
    assert issues({**config(), "catalogLibrary": {"version": 1, "definitions": [entry]}})


def test_accepts_unicode_point_bounds_and_legacy_savings_type() -> None:
    value = config()
    value["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            definition(
                kind="group",
                type="savings",
                name="😀" * 200,
                originKey="😀" * 2000,
                localizedNames={"en": "😀" * 200, "pt-BR": "Nome"},
            )
        ],
    }
    value["years"]["2020"]["groups"][0].update({"type": "savings", "libraryDefinitionId": "custom:item"})
    assert issues(value) == []


def test_legacy_origin_keeps_existing_long_and_untrimmed_names_compatible() -> None:
    value = config()
    name = "  " + "Legacy " * 400 + "\n label  "
    value["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            definition(
                name=name,
                originKey=json.dumps(["item", name]),
                localizedNames={"en": " Name ", "pt-BR": " Nome "},
            )
        ],
    }
    assert issues(value) == []
    assert value["catalogLibrary"]["definitions"][0]["name"] == name


def test_only_exact_legacy_label_copies_can_exceed_translation_bounds() -> None:
    value = config()
    name = ("Legacy " * 40).strip()
    value["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            definition(
                name=name,
                originKey=json.dumps(["item", name]),
            )
        ],
    }
    item(value).update({"libraryDefinitionId": "custom:item", "localizedNames": {"en": name, "pt-BR": name}})
    budget_config._validate_budget_config_for_persistence(value)
    item(value)["localizedNames"]["en"] = name + " changed"
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_config_for_persistence(value)
    item(value)["localizedNames"]["en"] = name
    del value["catalogLibrary"]["definitions"][0]["originKey"]
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_config_for_persistence(value)


def test_rejects_duplicate_custom_ids() -> None:
    assert len(issues({**config(), "catalogLibrary": {"version": 1, "definitions": [definition(), definition()]}})) == 1


@pytest.mark.parametrize(
    "ref",
    [
        None,
        "custom:missing",
        "builtin:item:future.unknown",
        "builtin:item:income.salary",
        "__proto__",
        "constructor",
    ],
)
def test_rejects_bad_references(ref: object) -> None:
    value = config()
    item(value)["libraryDefinitionId"] = ref
    assert len(issues(value)) == 1


def test_cross_kind_reference_still_requires_compatible_financial_purpose() -> None:
    value = config()
    value["catalogLibrary"] = {"version": 1, "definitions": [definition(kind="group", type="income")]}
    item(value)["libraryDefinitionId"] = "custom:item"
    value["years"]["2020"]["groups"][0]["libraryDefinitionId"] = "custom:item"
    assert len(issues(value)) == 2


@pytest.mark.parametrize(
    ("source_kind", "target_kind", "builtin"),
    [
        ("group", "item", False),
        ("category", "category", False),
        ("item", "group", False),
        ("group", "item", True),
        ("category", "category", True),
        ("item", "group", True),
    ],
)
def test_same_purpose_can_be_reused_at_every_structure_level(source_kind: str, target_kind: str, builtin: bool) -> None:
    value = config()
    group = value["years"]["2020"]["groups"][0]
    category = group["categories"][0]
    target = {"group": group, "category": category, "item": item(value)}[target_kind]
    if builtin:
        target["libraryDefinitionId"] = f"builtin:{source_kind}:" + (
            "discretionary" if source_kind == "group" else "food.groceries"
        )
    else:
        value["catalogLibrary"] = {
            "version": 1,
            "definitions": [
                definition(
                    kind=source_kind,
                    financialType="expense",
                    **({"type": "discretionary"} if source_kind == "group" else {}),
                )
            ],
        }
        target["libraryDefinitionId"] = "custom:item"
    assert issues(value) == []
    budget_config._validate_budget_config_for_persistence(value)
    group["type"] = "income"
    assert issues(value)


def test_canonical_rebinding_retires_alias_without_deleting_stale_peer_money() -> None:
    before = config()
    before["catalogLibrary"] = {"version": 1, "definitions": [definition()]}
    item(before)["libraryDefinitionId"] = "custom:item"
    after = deepcopy(before)
    later = "2000-01-02T00:00:00.000Z"
    after["catalogLibrary"]["definitions"][0].update(retired=True, updatedAt=later)
    item(after).update(libraryDefinitionId="builtin:item:utilities.household", updatedAt=later)
    for current, incoming in ((before, after), (after, before)):
        merged = budget_config._merge_budget_configs(current, incoming)
        budget_config._validate_budget_config_for_persistence(merged)
        assert item(merged)["libraryDefinitionId"] == "builtin:item:utilities.household"
        for field in ("values", "valueItemIds", "staticValueMeta"):
            assert merged["years"]["2020"][field] == before["years"]["2020"][field]
        assert "deletedAt" not in merged["catalogLibrary"]["definitions"][0]


def test_deleted_definition_is_terminal_even_against_a_newer_restore_and_new_placements() -> None:
    value = config()
    deleted = {**value, "catalogLibrary": {"version": 1, "definitions": [definition(retired=True, deletedAt=STAMP)]}}
    peer = deepcopy(value)
    peer["catalogLibrary"] = {"version": 1, "definitions": [definition(updatedAt="2000-01-03T00:00:00Z")]}
    item(peer)["libraryDefinitionId"] = "custom:item"
    for current, incoming in ((deleted, peer), (peer, deleted)):
        merged = budget_config._merge_budget_configs(current, incoming)
        assert merged["catalogLibrary"]["definitions"][0]["deletedAt"] == STAMP
        assert merged["years"]["2020"]["values"] == {}
        assert merged["years"]["2020"]["groups"][0]["categories"][0]["items"] == []


def test_deleted_definition_merges_by_deletion_clock_not_unrelated_later_update_clock() -> None:
    value = config()
    earlier = definition(retired=True, deletedAt=STAMP, updatedAt="2000-01-03T00:00:00Z")
    later = definition(retired=True, deletedAt="2000-01-02T00:00:00Z")
    for a, b in ((earlier, later), (later, earlier)):
        merged = budget_config._merge_budget_configs(
            {**value, "catalogLibrary": {"version": 1, "definitions": [a]}},
            {**value, "catalogLibrary": {"version": 1, "definitions": [b]}},
        )
        assert merged["catalogLibrary"]["definitions"] == [later]


def test_newer_older_client_definition_cannot_erase_immutable_optional_hints() -> None:
    value = config()
    older = definition(financialType="expense", originKey="historical-purpose")
    newer = definition(name="Renamed", updatedAt="2000-01-03T00:00:00Z")
    for a, b in ((older, newer), (newer, older)):
        merged = budget_config._merge_budget_configs(
            {**value, "catalogLibrary": {"version": 1, "definitions": [a]}},
            {**value, "catalogLibrary": {"version": 1, "definitions": [b]}},
        )
        assert merged["catalogLibrary"]["definitions"] == [
            {**newer, "financialType": "expense", "originKey": "historical-purpose"}
        ]


@pytest.mark.parametrize("hidden", [None, 0])
def test_visibility_requires_boolean(hidden: object) -> None:
    value = config()
    item(value)["tableHidden"] = hidden
    assert len(issues(value)) == 1


def test_shared_merge_vectors_match_in_both_orders_without_whole_library_lww() -> None:
    for left, right in ((VECTORS["current"], VECTORS["incoming"]), (VECTORS["incoming"], VECTORS["current"])):
        before = deepcopy((left, right))
        current = {
            **config(),
            "catalogLibrary": left,
            "_mergeMeta": {"topLevel": {"catalogLibrary": "2000-02-01T00:00:00Z"}},
        }
        incoming = {**config(), "catalogLibrary": right, "_mergeMeta": {"topLevel": {"catalogLibrary": STAMP}}}
        merged = budget_config._merge_budget_configs(current, incoming)
        budget_config._validate_budget_config_for_persistence(merged)
        assert merged["catalogLibrary"] == VECTORS["expected"]
        assert (left, right) == before


def test_missing_field_keeps_present_library_from_either_side() -> None:
    current = {**config(), "catalogLibrary": VECTORS["expected"]}
    for left, right in ((current, config()), (config(), current)):
        assert budget_config._merge_budget_configs(left, right)["catalogLibrary"] == VECTORS["expected"]


@pytest.mark.parametrize(
    "overrides",
    [
        {"kind": "category"},
        {"kind": "group", "type": "income"},
        {"originKey": "different meaning"},
        {"financialType": "income"},
    ],
)
def test_definition_identity_collision_never_uses_newer_clock(overrides: dict) -> None:
    left = {
        **config(),
        "catalogLibrary": {
            "version": 1,
            "definitions": [definition(originKey="original meaning", financialType="expense")],
        },
    }
    right = {
        **config(),
        "catalogLibrary": {
            "version": 1,
            "definitions": [
                definition(
                    **{
                        "originKey": "original meaning",
                        "financialType": "expense",
                        "updatedAt": "2000-01-02T00:00:00Z",
                        **overrides,
                    }
                )
            ],
        },
    }
    for current, incoming in ((left, right), (right, left)):
        with pytest.raises(budget_config.BudgetCatalogMergeConflict):
            budget_config._merge_budget_configs(current, incoming)


def test_real_config_endpoint_merges_disjoint_definitions_and_rejects_invalid_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.budget_api_helpers import create_budget, save_budget

    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    directory = tmp_path / "configs"
    directory.mkdir()
    path = directory / "budget.json"
    path.write_text(json.dumps({**config(), "catalogLibrary": VECTORS["current"]}), encoding="utf-8")
    with TestClient(api.app) as client:
        loaded = create_budget(client)
        path = directory / "budget-catalog-preview.json"
        incoming = {**deepcopy(loaded), "catalogLibrary": VECTORS["incoming"]}
        assert save_budget(client, incoming, loaded["_budgetDataset"]).json()["errors"] == {}
        saved = json.loads(path.read_text(encoding="utf-8"))
        assert saved["catalogLibrary"] == VECTORS["expected"]
        original = path.read_bytes()
        item(incoming)["libraryDefinitionId"] = "custom:missing"
        response = save_budget(client, incoming, loaded["_budgetDataset"])
        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "budget_config_invalid"
        assert path.read_bytes() == original
