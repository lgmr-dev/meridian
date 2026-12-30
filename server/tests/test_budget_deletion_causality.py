from __future__ import annotations

import json
from copy import deepcopy
from itertools import permutations
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.budget import config as budget_config
from server.features.budget.deletion import (
    BudgetRowDeletionConflict,
    capture_budget_deletion_relations,
    merge_budget_deletion_events,
    observe_budget_deletion_relations,
)
from server.platform import runtime
from server.tests.test_budget_row_deletion import DELETED, LATER, STAMP, config

EVENT_A = "10000000-0000-4000-8000-000000000001"
EVENT_B = "10000000-0000-4000-8000-000000000002"
NEWER = "2000-01-04T00:00:00.000003Z"


def observe(value: dict, *sources: dict) -> dict:
    return observe_budget_deletion_relations(
        value,
        *sources,
        tie_key=budget_config._budget_merge_tie_key,
        definition_id=budget_config._budget_deletion_definition_resolver(value),
    )


def author_delete(
    value: dict,
    *,
    year: str = "2021",
    identity: str = "i-Deleted",
    kind: str = "item",
    event_id: str = EVENT_A,
    definition_id: str | None = None,
) -> dict:
    result = observe(value)
    contexts = []
    targets = []
    for year_key in result["years"] if definition_id else [year]:
        data = result["years"][year_key]
        relations = capture_budget_deletion_relations(
            data,
            tie_key=budget_config._budget_merge_tie_key,
            definition_id=budget_config._budget_deletion_definition_id,
        )
        current = deepcopy(data)
        current.pop("deletionRelations", None)
        current_rows = capture_budget_deletion_relations(
            current,
            tie_key=budget_config._budget_merge_tie_key,
            definition_id=budget_config._budget_deletion_definition_id,
        )["rows"]
        selected = (
            {row["id"] for row in current_rows if row["definitionId"] == definition_id} if definition_id else {identity}
        )
        changed = True
        while changed:
            before = len(selected)
            selected.update(row["id"] for row in current_rows if row["parentId"] in selected)
            changed = len(selected) != before
        selected_transactions = {
            tx["id"]
            for month in (data.get("months") or {}).values()
            for tx in month.get("transactions") or []
            if tx.get("tagItemId") in selected
        }
        contexts.append(
            {
                "year": year_key,
                "incarnationId": data.get("incarnationId"),
                "incarnationCreatedAt": data.get("incarnationCreatedAt"),
                "type": data["type"],
                "preserveRows": [row for row in relations["rows"] if row["id"] not in selected],
                "preserveTransactions": [
                    tx for tx in relations["transactions"] if tx["id"] not in selected_transactions
                ],
            }
        )
        targets = [{"id": row["id"], "kind": row["kind"]} for row in current_rows if row["id"] in selected]
    data = result["years"][year]
    scope = (
        {"kind": "definition", "definitionId": definition_id}
        if definition_id
        else {
            "kind": "rows",
            "year": year,
            "incarnationId": data.get("incarnationId"),
            "incarnationCreatedAt": data.get("incarnationCreatedAt"),
            "targets": targets,
        }
    )
    event = {"id": event_id, "deletedAt": DELETED, "scope": scope, "contexts": contexts}
    result["deletionEvents"] = [*(result.get("deletionEvents") or []), event]
    if definition_id:
        next(entry for entry in result["catalogLibrary"]["definitions"] if entry["id"] == definition_id).update(
            {"deletedAt": DELETED, "updatedAt": DELETED, "retired": True}
        )
    return budget_config._prepare_budget_config_for_persistence(result)


def late_transaction(value: dict, *, item: str = "Deleted", stamp: str = LATER, item_id: str | None = None) -> dict:
    result = deepcopy(value)
    result["years"]["2021"]["months"]["1"]["transactions"].append(
        {
            "id": "late",
            "date": "2021-01-06",
            "amount": -25.75,
            "currency": "EUR",
            "tag": item,
            "tagItemId": item_id or f"i-{item}",
            "updatedAt": stamp,
        }
    )
    return observe(result, value)


def retag(value: dict, *, stamp: str = NEWER) -> dict:
    result = deepcopy(value)
    next(tx for tx in result["years"]["2021"]["months"]["1"]["transactions"] if tx["id"] == "late").update(
        {"tag": "Kept", "tagItemId": "i-Kept", "updatedAt": stamp}
    )
    return observe(result, value)


def transaction_ids(value: dict, year: str = "2021") -> set[str]:
    return {tx["id"] for month in value["years"][year].get("months", {}).values() for tx in month["transactions"]}


def merged_variants(*replicas: dict) -> list[dict]:
    results = []
    for a, b, c in permutations(replicas):
        for result in (
            budget_config._merge_budget_configs(budget_config._merge_budget_configs(a, b), c),
            budget_config._merge_budget_configs(a, budget_config._merge_budget_configs(b, c)),
        ):
            budget_config._validate_budget_config_for_persistence(result)
            results.append(result)
    return results


def assert_same_financial_results(results: list[dict]) -> None:
    def project(value: dict) -> dict:
        result = deepcopy(value)
        result.pop("_meta", None)
        result.pop("_mergeMeta", None)
        return result

    assert all(project(value) == project(results[0]) for value in results[1:])


def test_unseen_transaction_retag_is_associative_across_all_orders_and_parenthesizations() -> None:
    baseline = config()
    deletion = author_delete(baseline)
    original = late_transaction(baseline)
    retagged = retag(original)
    results = merged_variants(deletion, original, retagged)
    assert_same_financial_results(results)
    assert all("late" not in transaction_ids(result) for result in results)
    assert all(result["years"]["2021"]["months"]["1"]["manualEntries"] == {"Kept": -2} for result in results)


@pytest.mark.parametrize("stamp", [LATER, NEWER])
def test_transaction_already_observed_outside_deletion_is_protected_in_all_orders(stamp: str) -> None:
    original = late_transaction(config())
    moved = retag(original, stamp=stamp)
    deletion = author_delete(moved)
    results = merged_variants(deletion, original, moved)
    assert_same_financial_results(results)
    assert all("late" in transaction_ids(result) for result in results)


@pytest.mark.parametrize("observed", [False, True])
def test_parent_move_uses_the_specific_event_observation_cut(observed: bool) -> None:
    baseline = config()
    original = deepcopy(baseline)
    original["years"]["2021"]["groups"][0]["categories"][0]["items"].append(
        {"id": "late-child", "name": "Late child", "updatedAt": LATER}
    )
    original = late_transaction(original, item="Late child", item_id="late-child")
    moved = deepcopy(original)
    groups = moved["years"]["2021"]["groups"]
    child = groups[0]["categories"][0]["items"].pop()
    child["updatedAt"] = NEWER
    groups[1]["categories"][0]["items"].append(child)
    moved = observe(moved, original)
    deletion = author_delete(moved if observed else baseline, identity="g-Deleted", kind="group")
    results = merged_variants(deletion, original, moved)
    assert_same_financial_results(results)
    assert all(("late" in transaction_ids(result)) is observed for result in results)


@pytest.mark.parametrize("observed", [False, True])
def test_shared_definition_fork_uses_the_specific_event_observation_cut(observed: bool) -> None:
    baseline = config()
    baseline["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            {"id": f"custom:{name}", "kind": "category", "name": name, "updatedAt": STAMP} for name in ("old", "new")
        ],
    }
    baseline["years"]["2021"]["groups"][0]["categories"][0]["libraryDefinitionId"] = "custom:old"
    original = deepcopy(baseline)
    original["years"]["2021"]["groups"][0]["categories"].append(
        {
            "id": "late-category",
            "name": "Late category",
            "updatedAt": LATER,
            "libraryDefinitionId": "custom:old",
            "items": [{"id": "late-child", "name": "Late child", "updatedAt": LATER}],
        }
    )
    original = late_transaction(original, item="Late child", item_id="late-child")
    forked = deepcopy(original)
    forked["years"]["2021"]["groups"][0]["categories"][1].update(
        {"libraryDefinitionId": "custom:new", "updatedAt": NEWER}
    )
    forked = observe(forked, original)
    deletion = author_delete(forked if observed else baseline, definition_id="custom:old")
    results = merged_variants(deletion, original, forked)
    assert_same_financial_results(results)
    assert all(("late" in transaction_ids(result)) is observed for result in results)


def test_conflicting_immutable_event_ids_fail_closed() -> None:
    deleted = author_delete(config())
    changed = deepcopy(deleted)
    changed["deletionEvents"][0]["contexts"][0]["preserveTransactions"] = []
    with pytest.raises(BudgetRowDeletionConflict, match="immutable"):
        merge_budget_deletion_events(
            deleted["deletionEvents"], changed["deletionEvents"], tie_key=budget_config._budget_merge_tie_key
        )


def test_legacy_barrier_does_not_guess_an_out_of_scope_historical_transaction_cut() -> None:
    original = late_transaction(config())
    moved = retag(original)
    legacy = deepcopy(config())
    legacy["years"]["2021"]["rowDeletionTombstones"] = {"i-Deleted": {"kind": "item", "deletedAt": DELETED}}
    with pytest.raises(BudgetRowDeletionConflict, match="ambiguous"):
        budget_config._merge_budget_configs(legacy, moved)


def test_year_local_cascade_does_not_consume_transaction_moved_to_another_year() -> None:
    baseline = config()
    baseline["years"]["2022"] = deepcopy(baseline["years"]["2021"])
    baseline["years"]["2022"]["months"]["1"]["transactions"] = []
    original = late_transaction(baseline)
    moved = deepcopy(original)
    tx = moved["years"]["2021"]["months"]["1"]["transactions"].pop()
    tx.update(
        {"date": "2022-01-06", "movedFromPeriod": "2021-01", "tag": "Kept", "tagItemId": "i-Kept", "updatedAt": NEWER}
    )
    moved["years"]["2022"]["months"]["1"]["transactions"].append(tx)
    moved = observe(moved, original)
    results = merged_variants(author_delete(baseline), original, moved)
    assert_same_financial_results(results)
    assert all(
        "late" not in transaction_ids(result) and "late" in transaction_ids(result, "2022") for result in results
    )


@pytest.mark.parametrize("both_observed", [False, True])
def test_two_events_do_not_share_their_departure_exemptions(both_observed: bool) -> None:
    baseline = config()
    baseline["years"]["2021"]["groups"][1]["categories"][0]["items"].append(
        {"id": "i-Other", "name": "Other", "updatedAt": STAMP}
    )
    original = late_transaction(baseline)
    first_move = retag(original)
    next_move = deepcopy(first_move)
    next(tx for tx in next_move["years"]["2021"]["months"]["1"]["transactions"] if tx["id"] == "late").update(
        {"tag": "Other", "tagItemId": "i-Other", "updatedAt": "2000-01-05T00:00:00.000004Z"}
    )
    next_move = observe(next_move, first_move)
    first_delete = author_delete(first_move)
    second_delete = author_delete(next_move if both_observed else first_move, identity="i-Kept", event_id=EVENT_B)
    results = merged_variants(first_delete, second_delete, next_move)
    assert_same_financial_results(results)
    assert all(("late" in transaction_ids(result)) is both_observed for result in results)


def test_crossed_event_cuts_cannot_authorize_an_unconfirmed_transaction_cascade() -> None:
    originally_elsewhere = config()
    groups = originally_elsewhere["years"]["2021"]["groups"]
    groups[1]["categories"][0]["items"].append(groups[0]["categories"][0]["items"].pop())
    originally_elsewhere["years"]["2021"]["months"]["1"]["transactions"] = []
    back = deepcopy(originally_elsewhere)
    groups = back["years"]["2021"]["groups"]
    child = groups[1]["categories"][0]["items"].pop()
    child["updatedAt"] = LATER
    groups[0]["categories"][0]["items"].append(child)
    back = observe(back, originally_elsewhere)
    second_delete = author_delete(back, identity="c-Kept", kind="category", event_id=EVENT_B)
    added = late_transaction(back)
    moved = deepcopy(added)
    moved["years"]["2021"]["groups"][1]["categories"].append(
        {
            "id": "c-Destination",
            "name": "Destination",
            "updatedAt": NEWER,
            "items": [{"id": "i-Destination", "name": "Destination", "updatedAt": NEWER}],
        }
    )
    next(tx for tx in moved["years"]["2021"]["months"]["1"]["transactions"] if tx["id"] == "late").update(
        {"tag": "Destination", "tagItemId": "i-Destination", "updatedAt": "2000-01-05T00:00:00.000004Z"}
    )
    moved = observe(moved, added)
    first_delete = author_delete(moved, identity="c-Deleted", kind="category")
    results = merged_variants(first_delete, second_delete, moved)
    assert_same_financial_results(results)
    assert all("late" in transaction_ids(result) for result in results)


@pytest.mark.parametrize("boundary", ["incarnation", "replacement"])
def test_new_generation_never_inherits_old_relations_or_deletion_authority(boundary: str) -> None:
    baseline = config()
    original = late_transaction(baseline)
    deleted = author_delete(baseline)
    fresh = deepcopy(baseline)
    if boundary == "incarnation":
        fresh["years"]["2021"].update({"incarnationId": "fresh-year", "incarnationCreatedAt": NEWER})
    else:
        fresh.update({"replacementId": "fresh-root", "replacementCreatedAt": NEWER})
    fresh = observe(fresh)
    results = merged_variants(deleted, original, fresh)
    assert_same_financial_results(results)
    for result in results:
        year = result["years"]["2021"]
        assert "rowDeletionTombstones" not in year
        assert transaction_ids(result) == {"tx-Deleted", "tx-Kept"}
        assert {tx["id"] for tx in year["deletionRelations"]["transactions"]} == {"tx-Deleted", "tx-Kept"}


def test_type_change_keeps_structural_deletion_but_not_losing_type_transaction_observations() -> None:
    baseline = config()
    original = late_transaction(baseline)
    changed = deepcopy(baseline)
    changed["years"]["2021"] = deepcopy(changed["years"]["2020"])
    changed["_mergeMeta"] = {"years": {"2021": {"__year": NEWER, "type": NEWER}}}
    changed = observe(changed, original)
    results = merged_variants(author_delete(baseline), original, changed)
    assert_same_financial_results(results)
    for result in results:
        year = result["years"]["2021"]
        assert year["type"] == "static"
        assert year["values"] == {"Kept": [-4] * 12}
        assert year["deletionRelations"]["transactions"] == []


@pytest.mark.parametrize("failure", ["null", "version", "money", "duplicate", "kind", "future", "extra"])
def test_malformed_relation_metadata_fails_before_legacy_normalization(failure: str) -> None:
    value = observe(config())
    value.pop("schemaVersion")
    relations = value["years"]["2021"]["deletionRelations"]
    if failure == "null":
        value["years"]["2021"]["deletionRelations"] = None
    elif failure == "version":
        relations["version"] = True
    elif failure == "money":
        relations["transactions"][0]["amount"] = -25.75
    elif failure == "duplicate":
        relations["rows"].append(deepcopy(relations["rows"][0]))
    elif failure == "kind":
        extra = deepcopy(relations["rows"][0])
        extra["kind"] = "item" if extra["kind"] != "item" else "category"
        relations["rows"].append(extra)
    elif failure == "future":
        relations["rows"][0]["updatedAt"] = "9999-01-01T00:00:00.000Z"
    else:
        relations["extra"] = True
    before = deepcopy(value)
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(value)
    assert value == before
    assert value["years"]["2021"]["months"]["1"]["transactions"][0]["amount"] == -12


@pytest.mark.parametrize("failure", ["default", "duplicate", "context", "target", "cause", "payload"])
def test_malformed_deletion_event_metadata_fails_before_removing_money(failure: str) -> None:
    value = author_delete(config())
    event = value["deletionEvents"][0]
    if failure == "default":
        event["scope"] = {"kind": "definition", "definitionId": "builtin:category:food.groceries"}
    elif failure == "duplicate":
        value["deletionEvents"].append(deepcopy(event))
    elif failure == "context":
        event["contexts"].append(deepcopy(event["contexts"][0]))
    elif failure == "target":
        event["scope"]["targets"].append({"id": "i-Deleted", "kind": "group"})
    elif failure == "cause":
        value["years"]["2021"]["rowDeletionTombstones"]["i-Deleted"]["causeIds"] = [EVENT_B]
    else:
        event["amount"] = -25.75
    before = deepcopy(value)
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(value)
    assert value == before


def test_preview_conflicting_event_and_ambiguous_legacy_cut_are_409_without_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(runtime._state, "pending_data_dir", None)
    directory = tmp_path / "configs"
    directory.mkdir()
    current_path = directory / "budget.json"
    current_path.write_text(json.dumps(config()), encoding="utf-8")
    original_bytes = current_path.read_bytes()
    with TestClient(api.app) as client:
        namespace = client.get("/api/config/user-configs").json()["namespaceId"]
        created = client.post("/api/config/budget-preview/create", json={"namespaceId": namespace})
        assert created.status_code == 200
        key = "meridian:budget-catalog-preview"
        value = created.json()["configs"][key]
        deleted = author_delete(value)
        body = {"namespaceId": namespace, "datasetId": value["_budgetDataset"]["id"], "config": deleted}
        saved = client.post("/api/config/budget-preview", json=body)
        assert saved.status_code == 200, saved.text
        path = directory / "budget-catalog-preview.json"
        saved_bytes = path.read_bytes()
        conflicting = deepcopy(deleted)
        conflicting["deletionEvents"][0]["contexts"][0]["preserveTransactions"] = []
        body["config"] = conflicting
        response = client.post("/api/config/budget-preview", json=body)
        assert response.status_code == 409, response.text
        assert path.read_bytes() == saved_bytes
        ambiguous = retag(late_transaction(value))
        ambiguous["years"]["2021"]["rowDeletionTombstones"] = {"i-Deleted": {"kind": "item", "deletedAt": DELETED}}
        body["config"] = ambiguous
        response = client.post("/api/config/budget-preview", json=body)
        assert response.status_code == 409, response.text
        assert path.read_bytes() == saved_bytes
    assert current_path.read_bytes() == original_bytes


@pytest.mark.parametrize(
    "financial_type,ancestors,name,expected",
    [
        (
            "expense",
            [{"name": "Deleted"}, {"name": "Deleted"}],
            "Deleted",
            "custom:legacy-library-i1c417:legacy-key-fn3m3b",
        ),
        (
            "expense",
            [{"name": "🏦 São"}, {"catalogId": "food.groceries"}],
            "Café 🥑",
            "custom:legacy-library-axqf0g:legacy-key-6jcoh4",
        ),
        (
            "discretionary",
            [{"planningGroup": "discretionary"}, {"name": "Line\nBreak"}],
            "\ud800 Legacy",
            "custom:legacy-library-7zdx0h:legacy-key-6hcnm1",
        ),
    ],
)
def test_effective_unmaterialized_library_ids_match_browser_utf16_vectors(
    financial_type, ancestors, name, expected
) -> None:
    assert budget_config._budget_deletion_definition_id({"name": name}, "item", ancestors, financial_type) == expected


@pytest.mark.parametrize(
    "kind,purpose",
    [("group", "income"), ("category", "food.groceries"), ("item", "food.groceries")],
)
def test_effective_default_library_ids_do_not_materialize_custom_copies(kind, purpose) -> None:
    node = {
        "name": "Unchanged",
        "catalogLabelMode": "default",
        "planningGroup" if kind == "group" else "catalogId": purpose,
    }
    before = deepcopy(node)
    assert budget_config._budget_deletion_definition_id(node, kind, [], "income") == f"builtin:{kind}:{purpose}"
    assert node == before


@pytest.mark.parametrize("observed", [False, True])
def test_unmaterialized_definition_new_year_fork_obeys_its_event_cut(observed: bool) -> None:
    baseline = config()
    old_id = budget_config._budget_deletion_definition_id(
        baseline["years"]["2021"]["groups"][0]["categories"][0]["items"][0],
        "item",
        [baseline["years"]["2021"]["groups"][0], baseline["years"]["2021"]["groups"][0]["categories"][0]],
        "expense",
    )
    baseline["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            {
                "id": old_id,
                "kind": "item",
                "name": "Deleted",
                "updatedAt": STAMP,
                "originKey": budget_config._budget_legacy_json_string(
                    ["item", "expense", ["custom", "Deleted"], ["custom", "Deleted"], "Deleted"]
                ),
            },
            {"id": "custom:fork", "kind": "item", "name": "Fork", "updatedAt": STAMP},
        ],
    }
    original = deepcopy(baseline)
    original["years"]["2022"] = deepcopy(original["years"]["2021"])
    original["years"]["2022"]["months"]["1"]["transactions"] = [
        {
            "id": "late",
            "date": "2022-01-06",
            "amount": -25.75,
            "currency": "EUR",
            "tag": "Deleted",
            "tagItemId": "i-Deleted",
            "updatedAt": LATER,
        }
    ]
    original = observe(original, baseline)
    forked = deepcopy(original)
    forked["years"]["2022"]["groups"][0]["categories"][0]["items"][0].update(
        {"libraryDefinitionId": "custom:fork", "updatedAt": NEWER}
    )
    forked = observe(forked, original)
    deleted = author_delete(forked if observed else baseline, definition_id=old_id)
    results = merged_variants(deleted, original, forked)
    assert_same_financial_results(results)
    assert all(("late" in transaction_ids(result, "2022")) is observed for result in results)


@pytest.mark.parametrize("rename_clock", [LATER, NEWER])
def test_unseen_child_rename_preserves_alias_history_and_removes_both_warning_payloads(rename_clock: str) -> None:
    baseline = config()
    baseline["tagHealthWarnings"] = [
        {
            "id": alias,
            "year": 2021,
            "code": "needs-review",
            "message": "Synthetic warning",
            "targetItem": alias,
            "transactionAmount": -25.75,
        }
        for alias in ("Zulu", "Alpha")
    ]
    original = deepcopy(baseline)
    original["years"]["2021"]["groups"][0]["categories"][0]["items"].append(
        {"id": "late-child", "name": "Zulu", "updatedAt": LATER}
    )
    original = late_transaction(original, item="Zulu", item_id="late-child")
    renamed = deepcopy(original)
    renamed["years"]["2021"]["groups"][0]["categories"][0]["items"][-1].update(
        {"name": "Alpha", "updatedAt": rename_clock}
    )
    renamed = observe(renamed, original)
    deleted = author_delete(baseline, identity="g-Deleted", kind="group")
    results = merged_variants(deleted, original, renamed)
    assert_same_financial_results(results)
    for result in results:
        assert "late" not in transaction_ids(result)
        assert result["tagHealthWarnings"] == []
        assert result["years"]["2021"]["rowDeletionTombstones"]["late-child"]["alias"] == "Zulu"


def test_legacy_definition_without_event_rejects_an_ambiguous_historical_fork() -> None:
    baseline = config()
    baseline["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            {"id": "custom:old", "kind": "category", "name": "Old", "updatedAt": STAMP},
            {"id": "custom:new", "kind": "category", "name": "New", "updatedAt": STAMP},
        ],
    }
    baseline["years"]["2021"]["groups"][0]["categories"][0]["libraryDefinitionId"] = "custom:old"
    forked = deepcopy(baseline)
    forked["years"]["2021"]["groups"][0]["categories"][0].update(
        {"libraryDefinitionId": "custom:new", "updatedAt": LATER}
    )
    forked = observe(forked, baseline)
    deleted = deepcopy(baseline)
    deleted["catalogLibrary"]["definitions"][0].update({"deletedAt": DELETED, "updatedAt": DELETED, "retired": True})
    deleted = budget_config._prepare_budget_config_for_persistence(deleted)
    before = deepcopy((deleted, forked))
    for a, b in ((deleted, forked), (forked, deleted)):
        with pytest.raises(BudgetRowDeletionConflict, match="ambiguous"):
            budget_config._merge_budget_configs(a, b)
    assert (deleted, forked) == before


@pytest.mark.parametrize("failure", ["numeric-year", "missing-context", "wrong-context", "row-kind", "alias-money"])
def test_scope_and_live_identity_metadata_rejects_noncanonical_evidence(failure: str) -> None:
    value = author_delete(config())
    event = value["deletionEvents"][0]
    if failure == "numeric-year":
        event["scope"]["year"] = 2021
    elif failure == "missing-context":
        event["contexts"] = []
    elif failure == "wrong-context":
        event["contexts"][0]["year"] = "2020"
    elif failure == "row-kind":
        next(row for row in value["years"]["2021"]["deletionRelations"]["rows"] if row["id"] == "i-Kept")["kind"] = (
            "category"
        )
    else:
        value["years"]["2021"]["deletionRelations"]["rows"][0]["alias"] = -25.75
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(value)


def test_implicit_purpose_collision_fails_closed_without_mutating_financial_records() -> None:
    value = config()
    identity = budget_config._budget_deletion_definition_id(
        {"name": "Deleted"}, "item", [{"name": "Deleted"}, {"name": "Deleted"}], "expense"
    )
    value["catalogLibrary"] = {
        "version": 1,
        "definitions": [
            {
                "id": identity,
                "kind": "item",
                "name": "Conflicting purpose",
                "originKey": "different legacy origin",
                "updatedAt": STAMP,
            }
        ],
    }
    before = deepcopy(value)
    with pytest.raises(budget_config.BudgetCatalogMergeConflict, match="ambiguous"):
        budget_config._prepare_budget_config_for_persistence(value)
    assert value == before


def test_static_round_trip_does_not_replay_losing_dynamic_terminal_transactions() -> None:
    baseline = config()
    deleted = author_delete(baseline)
    original = late_transaction(baseline)
    changed = deepcopy(baseline)
    changed["years"]["2021"] = deepcopy(changed["years"]["2020"])
    changed["_mergeMeta"] = {"years": {"2021": {"__year": NEWER}}}
    static = budget_config._merge_budget_configs(budget_config._merge_budget_configs(deleted, original), changed)
    dynamic = deepcopy(baseline)
    dynamic["_mergeMeta"] = {"years": {"2021": {"__year": "2000-01-06T00:00:00.000Z"}}}
    dynamic = retag(late_transaction(dynamic))
    for a, b in ((static, dynamic), (dynamic, static)):
        result = budget_config._merge_budget_configs(a, b)
        budget_config._validate_budget_config_for_persistence(result)
        assert result["years"]["2021"]["type"] == "dynamic"
        assert "late" not in transaction_ids(result)


def test_identifier_only_observation_backup_remains_valid_and_alias_is_not_cascade_authority() -> None:
    original = late_transaction(config())
    moved = retag(original)
    deleted = author_delete(moved)
    for data in deleted["years"].values():
        for row in (data.get("deletionRelations") or {}).get("rows", []):
            row.pop("alias", None)
    for event in deleted["deletionEvents"]:
        for context in event["contexts"]:
            for row in context["preserveRows"]:
                row.pop("alias", None)
    budget_config._validate_budget_config_for_persistence(deleted)
    results = merged_variants(deleted, original, moved)
    assert_same_financial_results(results)
    assert all("late" in transaction_ids(result) for result in results)


def implicit_legacy_definition_fixture(kind: str, *, observed: bool) -> tuple[dict, str]:
    value = config()
    group = value["years"]["2021"]["groups"][0]
    category = group["categories"][0]
    node, ancestors = {
        "group": (group, []),
        "category": (category, [group]),
        "item": (category["items"][0], [group, category]),
    }[kind]
    identity = budget_config._budget_deletion_definition_id(node, kind, ancestors, group["type"])
    definition = {
        "id": identity,
        "kind": kind,
        "name": node["name"],
        "originKey": budget_config._budget_legacy_json_string(
            [kind, group["type"], *[["custom", ancestor["name"]] for ancestor in ancestors], node["name"]]
        ),
        "updatedAt": STAMP,
    }
    if kind == "group":
        definition["type"] = group["type"]
    value["catalogLibrary"] = {"version": 1, "definitions": [definition]}
    return (observe(value) if observed else value), identity


@pytest.mark.parametrize("kind", ["group", "category", "item"])
@pytest.mark.parametrize("observed", [False, True])
def test_legacy_definition_deletes_current_implicit_uses_without_inventing_a_fork(kind: str, observed: bool) -> None:
    original, identity = implicit_legacy_definition_fixture(kind, observed=observed)
    removed = deepcopy(original)
    removed["catalogLibrary"]["definitions"][0].update({"deletedAt": DELETED, "updatedAt": DELETED, "retired": True})
    before = deepcopy(original)
    removed = budget_config._prepare_budget_config_for_persistence(removed)
    peer = deepcopy(original)
    peer["years"]["2021"]["groups"][0]["updatedAt"] = LATER
    results = merged_variants(removed, original, peer)
    assert_same_financial_results(results)
    for result in results:
        assert transaction_ids(result) == {"tx-Kept"}
        assert result["years"]["2021"]["months"]["1"]["manualEntries"] == {"Kept": -2}
        assert result["years"]["2020"]["values"] == {"Kept": [-4] * 12}
        assert (
            next(definition for definition in result["catalogLibrary"]["definitions"] if definition["id"] == identity)[
                "deletedAt"
            ]
            == DELETED
        )
    assert original == before
    assert all("libraryDefinitionId" not in group for data in original["years"].values() for group in data["groups"])


@pytest.mark.parametrize("kind", ["group", "category", "item"])
def test_legacy_definition_rejects_historical_implicit_use_after_a_real_fork(kind: str) -> None:
    original, _ = implicit_legacy_definition_fixture(kind, observed=True)
    removed = deepcopy(original)
    removed["catalogLibrary"]["definitions"][0].update({"deletedAt": DELETED, "updatedAt": DELETED, "retired": True})
    removed = budget_config._prepare_budget_config_for_persistence(removed)
    forked = deepcopy(original)
    group = forked["years"]["2021"]["groups"][0]
    category = group["categories"][0]
    node = {"group": group, "category": category, "item": category["items"][0]}[kind]
    node.update({"name": "New purpose", "updatedAt": LATER})
    forked = observe(forked, original)
    before = deepcopy((removed, forked))
    for current, incoming in ((removed, forked), (forked, removed)):
        with pytest.raises(BudgetRowDeletionConflict, match="ambiguous"):
            budget_config._merge_budget_configs(current, incoming)
    assert (removed, forked) == before


def test_equivalent_live_relations_do_not_erase_explicit_peer_history() -> None:
    baseline = config()
    authored = observe(baseline)
    newer_without_history = deepcopy(baseline)
    newer_without_history["_mergeMeta"] = {"years": {"2021": {"__year": NEWER}}}
    before = deepcopy((baseline, authored, newer_without_history))
    results = [observe(baseline, baseline, authored)]
    results.extend(
        [
            budget_config._merge_budget_configs(authored, newer_without_history),
            budget_config._merge_budget_configs(newer_without_history, authored),
        ]
    )
    for result in results:
        budget_config._validate_budget_config_for_persistence(result)
        for year in baseline["years"]:
            assert result["years"][year]["deletionRelations"] == authored["years"][year]["deletionRelations"]
    assert (baseline, authored, newer_without_history) == before
