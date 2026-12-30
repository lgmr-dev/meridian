from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.budget import config as budget_config
from server.features.budget.deletion import capture_budget_deletion_relations, merge_budget_row_deletions
from server.platform import runtime

STAMP = "2000-01-01T00:00:00.000Z"
DELETED = "2000-01-02T00:00:00.000001Z"
LATER = "2000-01-03T00:00:00.000002Z"
VECTORS = json.loads(
    (Path(__file__).resolve().parents[2] / "tests/fixtures/budget_row_deletion_merge.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("vector", VECTORS, ids=lambda value: value["name"])
def test_shared_row_deletion_vectors_are_commutative_and_non_mutating(vector: dict) -> None:
    before = deepcopy(vector)
    for left, right in ((vector["current"], vector["incoming"]), (vector["incoming"], vector["current"])):
        assert (
            merge_budget_row_deletions(
                left, right, clock=budget_config._budget_timestamp_value, tie_key=budget_config._budget_merge_tie_key
            )
            == vector["expected"]
        )
    assert vector == before


def config() -> dict:
    groups = [
        {
            "id": f"g-{label}",
            "name": label,
            "type": "expense",
            "updatedAt": STAMP,
            "categories": [
                {
                    "id": f"c-{label}",
                    "name": label,
                    "updatedAt": STAMP,
                    "items": [{"id": f"i-{label}", "name": label, "updatedAt": STAMP}],
                }
            ],
        }
        for label in ("Deleted", "Kept")
    ]
    return budget_config._prepare_budget_config_for_persistence(
        {
            "years": {
                "2020": {
                    "type": "static",
                    "groups": deepcopy(groups),
                    "values": {"Deleted": [-12] * 12, "Kept": [-4] * 12},
                },
                "2021": {
                    "type": "dynamic",
                    "groups": deepcopy(groups),
                    "months": {
                        "1": {
                            "transactions": [
                                {
                                    "id": f"tx-{label}",
                                    "date": "2021-01-05",
                                    "amount": amount,
                                    "currency": "EUR",
                                    "tag": label,
                                    "tagItemId": f"i-{label}",
                                    "updatedAt": STAMP,
                                }
                                for label, amount in (("Deleted", -12), ("Kept", -4))
                            ],
                            "manualEntries": {"Deleted": -6, "Kept": -2},
                        }
                    },
                },
            }
        }
    )


def delete(value: dict, year: str, kind: str = "group") -> dict:
    result = deepcopy(value)
    prefix = {"group": "g", "category": "c", "item": "i"}[kind]
    result["years"][year]["rowDeletionTombstones"] = {f"{prefix}-Deleted": {"kind": kind, "deletedAt": DELETED}}
    return budget_config._prepare_budget_config_for_persistence(result)


def assert_deleted(value: dict, year: str) -> None:
    data = value["years"][year]
    assert all(
        item["id"] != "i-Deleted"
        for group in data["groups"]
        for category in group["categories"]
        for item in category["items"]
    )
    if data["type"] == "static":
        for key in ("values", "valueItemIds", "staticValueMeta"):
            assert "Deleted" not in data[key]
            assert "Kept" in data[key]
    else:
        for month in data["months"].values():
            assert all(tx.get("tagItemId") != "i-Deleted" and tx["id"] != "tx-Deleted" for tx in month["transactions"])
            for key in ("manualEntries", "manualEntryItemIds", "manualEntryMeta"):
                assert "Deleted" not in month[key]
        assert [tx["id"] for tx in data["months"]["1"]["transactions"]] == ["tx-Kept"]
        assert data["months"]["1"]["manualEntries"] == {"Kept": -2}


@pytest.mark.parametrize("year", ["2020", "2021"])
@pytest.mark.parametrize("kind", ["group", "category", "item"])
def test_deletion_removes_only_selected_year_records_and_defeats_newer_peer(year: str, kind: str) -> None:
    original = config()
    removed = delete(original, year, kind)
    assert_deleted(removed, year)
    other = "2021" if year == "2020" else "2020"
    assert removed["years"][other] == original["years"][other]
    peer = deepcopy(original)
    peer["years"][year]["groups"][0]["updatedAt"] = LATER
    peer["_mergeMeta"] = {"years": {year: {"__year": LATER}}}
    for left, right in ((removed, peer), (peer, removed)):
        merged = budget_config._merge_budget_configs(left, right)
        budget_config._validate_budget_config_for_persistence(merged)
        assert_deleted(merged, year)
        assert merged["years"][other] == budget_config._merge_budget_configs(original, original)["years"][other]
        assert "i-Deleted" in merged["years"][year]["rowDeletionTombstones"]


def test_scoped_static_backup_restore_uses_a_new_year_generation_and_preserves_later_edits() -> None:
    backup = config()
    removed = delete(backup, "2020", "item")
    removed["years"]["2020"]["values"]["Kept"][0] = -17
    removed["years"]["2020"]["staticValueMeta"]["Kept"][0] = LATER
    restored = deepcopy(removed)
    year = restored["years"]["2020"]
    year["groups"][0]["categories"][0]["items"] = deepcopy(
        backup["years"]["2020"]["groups"][0]["categories"][0]["items"]
    )
    for field in ("values", "valueItemIds", "staticValueMeta"):
        year[field]["Deleted"] = deepcopy(backup["years"]["2020"][field]["Deleted"])
    del year["rowDeletionTombstones"]["i-Deleted"]
    year["incarnationId"] = "explicit-scoped-restore"
    year["incarnationCreatedAt"] = LATER
    for left, right in ((restored, removed), (removed, restored)):
        merged = budget_config._merge_budget_configs(left, right)
        budget_config._validate_budget_config_for_persistence(merged)
        assert merged["years"]["2020"] == {
            **year,
            "deletionRelations": capture_budget_deletion_relations(
                year,
                tie_key=budget_config._budget_merge_tie_key,
                definition_id=budget_config._budget_deletion_definition_id,
            ),
        }
        assert merged["years"]["2020"]["values"]["Kept"][0] == -17
        assert merged["years"]["2021"] == budget_config._merge_budget_configs(backup, backup)["years"]["2021"]


def test_deleted_ancestor_captures_unseen_child_before_legacy_tombstone_drops_tree() -> None:
    original = config()
    removed = delete(original, "2020")
    removed["years"]["2020"]["schemaTombstones"] = {"g-Deleted": LATER}
    peer = deepcopy(original)
    category = peer["years"]["2020"]["groups"][0]["categories"][0]
    category["items"].append({"id": "i-unseen", "name": "Unseen", "updatedAt": LATER})
    peer["years"]["2020"]["values"]["Unseen"] = [-99] * 12
    peer["years"]["2020"]["valueItemIds"]["Unseen"] = "i-unseen"
    peer["years"]["2020"]["staticValueMeta"]["Unseen"] = [LATER] * 12
    for left, right in ((removed, peer), (peer, removed)):
        merged = budget_config._merge_budget_configs(left, right)
        assert merged["years"]["2020"]["rowDeletionTombstones"]["i-unseen"]["kind"] == "item"
        assert "Unseen" not in merged["years"]["2020"]["values"]


def test_late_transaction_identity_is_remembered_before_a_following_peer_retags_it() -> None:
    original = config()
    removed = delete(original, "2021")
    peer = deepcopy(original)
    late = {
        "id": "tx-late",
        "date": "2021-01-06",
        "amount": -99,
        "currency": "EUR",
        "tag": "Deleted",
        "tagItemId": "i-Deleted",
        "updatedAt": LATER,
    }
    peer["years"]["2021"]["months"]["1"]["transactions"].append(late)
    merged = budget_config._merge_budget_configs(removed, peer)
    assert "tx-late" in merged["years"]["2021"]["rowDeletionTombstones"]["i-Deleted"]["transactionIds"]
    late.update({"tag": "Kept", "tagItemId": "i-Kept"})
    for left, right in ((merged, peer), (peer, merged)):
        replay = budget_config._merge_budget_configs(left, right)
        assert_deleted(replay, "2021")
        assert all(tx["id"] != "tx-late" for tx in replay["years"]["2021"]["months"]["1"]["transactions"])


def test_known_deleted_transaction_cannot_return_retagged_in_another_month_of_same_year() -> None:
    original = config()
    removed = delete(original, "2021")
    peer = deepcopy(original)
    tx = peer["years"]["2021"]["months"]["1"]["transactions"].pop(0)
    tx.update({"date": "2021-02-01", "tag": "Kept", "tagItemId": "i-Kept", "updatedAt": LATER})
    peer["years"]["2021"]["months"]["2"] = {"transactions": [tx], "manualEntries": {}}
    for left, right in ((removed, peer), (peer, removed)):
        merged = budget_config._merge_budget_configs(left, right)
        assert_deleted(merged, "2021")


def test_legacy_hidden_archived_schema_tombstones_do_not_author_monetary_deletion() -> None:
    original = config()
    value = deepcopy(original)
    for data in value["years"].values():
        data["groups"][0].update({"tableHidden": True, "archived": True})
        data["schemaTombstones"] = {"g-Deleted": LATER}
    merged = budget_config._merge_budget_configs(value, value)
    assert merged["years"]["2020"]["values"] == original["years"]["2020"]["values"]
    assert merged["years"]["2021"]["months"]["1"]["manualEntries"] == {"Deleted": -6, "Kept": -2}
    assert len(merged["years"]["2021"]["months"]["1"]["transactions"]) == 2
    assert all("rowDeletionTombstones" not in year for year in merged["years"].values())


def test_disjoint_barriers_union_and_participate_in_year_semantic_clocks() -> None:
    original = config()
    left = delete(original, "2020", "item")
    right = deepcopy(original)
    right["years"]["2020"]["rowDeletionTombstones"] = {"i-Kept": {"kind": "item", "deletedAt": LATER}}
    for a, b in ((left, right), (right, left)):
        merged = budget_config._merge_budget_configs(a, b)
        assert merged["years"]["2020"]["values"] == {}
        assert set(merged["years"]["2020"]["rowDeletionTombstones"]) == {"i-Deleted", "i-Kept"}
        assert budget_config._budget_year_semantic_latest_ts(merged, "2020") == budget_config._budget_timestamp_value(
            LATER
        )


def test_terminal_definition_blocks_descendants_before_schema_tombstones_remove_ancestor() -> None:
    original = config()
    original["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            {"id": "custom:deleted-group", "kind": "group", "type": "expense", "name": "Deleted", "updatedAt": STAMP}
        ],
    }
    original["years"]["2020"]["groups"][0]["libraryDefinitionId"] = "custom:deleted-group"
    deleted = deepcopy(original)
    deleted["catalogLibrary"]["definitions"][0].update({"retired": True, "deletedAt": DELETED})
    deleted["years"]["2020"]["groups"].pop(0)
    deleted["years"]["2020"]["schemaTombstones"] = {"g-Deleted": LATER}
    for left, right in ((deleted, original), (original, deleted)):
        merged = budget_config._merge_budget_configs(left, right)
        assert "Deleted" not in merged["years"]["2020"]["values"]
        assert merged["years"]["2020"]["rowDeletionTombstones"]["i-Deleted"]["kind"] == "item"


@pytest.mark.parametrize("version", [None, 2])
@pytest.mark.parametrize(
    "barrier",
    [
        None,
        {"i": {}},
        {"i": {"kind": "item", "deletedAt": False}},
        {"i": {"kind": "item", "deletedAt": STAMP, "transactionIds": [{}]}},
        {"i": {"kind": "group", "deletedAt": STAMP, "transactionIds": ["tx"]}},
        {"i": {"kind": "item", "deletedAt": STAMP, "transactionIds": ["tx", "tx"]}},
    ],
)
def test_malformed_raw_deletion_metadata_fails_before_legacy_normalization(
    version: int | None, barrier: object
) -> None:
    value = config()
    if version is None:
        value.pop("schemaVersion")
    else:
        value["schemaVersion"] = version
    value["years"]["2020"]["rowDeletionTombstones"] = barrier
    before = deepcopy(value)
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(value)
    assert value == before


@pytest.mark.parametrize("version", [None, 2])
@pytest.mark.parametrize("year", ["2020", "2021"])
def test_deletion_cannot_sanitize_malformed_financial_input(version: int | None, year: str) -> None:
    value = config()
    if version is None:
        value.pop("schemaVersion")
    else:
        value["schemaVersion"] = version
    if year == "2020":
        value["years"][year]["values"]["Deleted"][0] = "not money"
    else:
        value["years"][year]["months"]["1"]["transactions"][0]["amount"] = "not money"
    value["years"][year]["rowDeletionTombstones"] = {"i-Deleted": {"kind": "item", "deletedAt": DELETED}}
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(value)


def test_barrier_kind_cannot_disagree_with_its_live_row_identity() -> None:
    value = config()
    value["years"]["2020"]["rowDeletionTombstones"] = {"i-Deleted": {"kind": "group", "deletedAt": DELETED}}
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(value)


def test_aliasless_barrier_preserves_unrelated_year_warnings() -> None:
    value = config()
    warning = {"id": "unrelated", "year": 2020, "code": "needs-review", "message": "Review unchanged"}
    value["tagHealthWarnings"] = [warning]
    value["years"]["2020"]["rowDeletionTombstones"] = {"orphan": {"kind": "item", "deletedAt": DELETED}}
    assert budget_config._prepare_budget_config_for_persistence(value)["tagHealthWarnings"] == [warning]


def test_preview_endpoint_applies_deletion_without_touching_current_and_rejects_malformed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(runtime._state, "pending_data_dir", None)
    directory = tmp_path / "configs"
    directory.mkdir()
    current = directory / "budget.json"
    current.write_text(json.dumps(config()), encoding="utf-8")
    before = current.read_bytes()
    with TestClient(api.app) as client:
        namespace = client.get("/api/config/user-configs").json()["namespaceId"]
        created = client.post("/api/config/budget-preview/create", json={"namespaceId": namespace})
        assert created.status_code == 200
        key = "meridian:budget-catalog-preview"
        value = created.json()["configs"][key]
        removed = delete(value, "2021")
        body = {"namespaceId": namespace, "datasetId": value["_budgetDataset"]["id"], "config": removed}
        response = client.post("/api/config/budget-preview", json=body)
        assert response.status_code == 200, response.text
        assert_deleted(response.json()["configs"][key], "2021")
        body["config"] = value
        replay = client.post("/api/config/budget-preview", json=body)
        assert replay.status_code == 200, replay.text
        assert_deleted(replay.json()["configs"][key], "2021")
        path = directory / "budget-catalog-preview.json"
        saved = path.read_bytes()
        body["config"]["years"]["2021"]["rowDeletionTombstones"] = {"bad": {"kind": "item"}}
        assert client.post("/api/config/budget-preview", json=body).status_code == 422
        assert path.read_bytes() == saved
        body["config"] = replay.json()["configs"][key]
        body["config"]["years"]["2021"]["rowDeletionTombstones"]["orphan-row"] = {"kind": "group", "deletedAt": DELETED}
        stored = client.post("/api/config/budget-preview", json=body)
        assert stored.status_code == 200, stored.text
        saved = path.read_bytes()
        body["config"]["years"]["2021"]["rowDeletionTombstones"]["orphan-row"]["kind"] = "item"
        conflict = client.post("/api/config/budget-preview", json=body)
        assert conflict.status_code == 409, conflict.text
        assert conflict.json()["detail"]["code"] == "budget_catalog_conflict"
        assert path.read_bytes() == saved
    assert current.read_bytes() == before
