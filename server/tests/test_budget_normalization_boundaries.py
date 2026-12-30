import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.budget import config as budget_config
from server.platform import config_store, runtime
from tests.budget_api_helpers import KEY, create_budget, save_budget

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures"
NULL_PATHS = json.loads((FIXTURES / "budget_null_boundaries.json").read_text())
UNICODE = json.loads((FIXTURES / "budget_unicode_authority.json").read_text())
REPLACEMENT = json.loads((FIXTURES / "budget_replacement_authority.json").read_text())
SAVINGS = json.loads((FIXTURES / "budget_legacy_savings.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("version", [None, 2])
@pytest.mark.parametrize("amount", [0, -100])
def test_safe_savings_reclassifies_on_read_and_persists_on_unchanged_save(tmp_path, monkeypatch, version, amount):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    value = json.loads(json.dumps(SAVINGS))
    if version == 2:
        value = budget_config._prepare_budget_config_for_persistence(value, allow_legacy_repair=True)
    value["years"]["2022"]["values"]["Contribution"] = [amount] * 12
    value["years"]["2022"]["groups"][2]["type"] = "savings"
    if version is not None:
        value["schemaVersion"] = version
    directory = tmp_path / "configs"
    directory.mkdir()
    path = directory / "budget.json"
    original = json.dumps(value).encode()
    path.write_bytes(original)
    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs").json()
        assert loaded["errors"] == {}
        restored = create_budget(client)
        canonical = directory / "budget-catalog-preview.json"
        assert restored["years"]["2022"]["groups"][2]["type"] == "expense"
        assert restored["years"]["2022"]["values"] == value["years"]["2022"]["values"]
        assert path.read_bytes() == original
        assert save_budget(client, restored, restored["_budgetDataset"]).json()["errors"] == {}
        stored = json.loads(canonical.read_bytes())
        assert stored["years"]["2022"]["groups"][2]["type"] == "expense"
        assert stored["years"]["2022"]["values"] == value["years"]["2022"]["values"]
        assert save_budget(client, value, restored["_budgetDataset"]).json()["errors"] == {}
        assert json.loads(canonical.read_bytes())["years"]["2022"] == stored["years"]["2022"]
        assert path.read_bytes() == original


def test_newer_legacy_credit_never_becomes_a_debit_in_reclassified_group(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    credit = budget_config._prepare_budget_config_for_persistence(SAVINGS, allow_legacy_repair=True)
    expense = json.loads(json.dumps(credit))
    expense["years"]["2022"]["values"]["Contribution"][1] = 0
    expense["years"]["2022"]["groups"][2]["type"] = "expense"
    expense["years"]["2022"]["groups"][2]["updatedAt"] = "2001-01-02T00:00:00.000Z"
    credit["years"]["2022"]["staticValueMeta"]["Contribution"][1] = "2001-01-03T00:00:00.000Z"
    for left, right in [(expense, credit), (credit, expense)]:
        merged = budget_config._merge_budget_configs(left, right)
        assert merged["years"]["2022"]["values"]["Contribution"][1] == 25
        with pytest.raises(budget_config.BudgetConfigValidationError):
            budget_config._prepare_budget_config_for_persistence(merged)
    directory = tmp_path / "configs"
    directory.mkdir()
    path = directory / "budget.json"
    path.write_text(json.dumps(expense), encoding="utf-8")
    original = path.read_bytes()
    with TestClient(api.app) as client:
        restored = create_budget(client)
        response = save_budget(client, credit, restored["_budgetDataset"])
        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "budget_config_invalid"
        assert path.read_bytes() == original


@pytest.mark.parametrize("version", [None, 2])
@pytest.mark.parametrize("kind", ["static", "dynamic"])
def test_legacy_savings_hydrates_and_round_trips_without_changing_history(tmp_path, monkeypatch, version, kind):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    value = json.loads(json.dumps(SAVINGS))
    if kind == "dynamic":
        year = value["years"]["2022"]
        year["type"] = "dynamic"
        del year["values"]
        year["months"] = {
            "1": {
                "transactions": [
                    {
                        "id": "saving-debit",
                        "date": "2022-01-06",
                        "currency": "EUR",
                        "amount": -100,
                        "tag": "Contribution",
                    },
                    {
                        "id": "saving-credit",
                        "date": "2022-01-07",
                        "currency": "EUR",
                        "amount": 25,
                        "tag": "Contribution",
                    },
                ],
                "manualEntries": {},
                "imports": [],
                "transactionTombstones": {},
                "importBatchTombstones": {},
            }
        }
    if version == 2:
        value = budget_config._prepare_budget_config_for_persistence(value, allow_legacy_repair=True)
    if version is not None:
        value["schemaVersion"] = version
    directory = tmp_path / "configs"
    directory.mkdir()
    path = directory / "budget.json"
    original = json.dumps(value).encode()
    path.write_bytes(original)
    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs").json()
        assert loaded["errors"] == {}
        restored = create_budget(client)
        assert restored["schemaVersion"] == 2
        assert restored["years"]["2022"]["groups"][2]["type"] == ("expense" if kind == "dynamic" else "savings")
        if kind == "static":
            assert restored["years"]["2022"]["values"] == SAVINGS["years"]["2022"]["values"]
        else:
            assert [tx["amount"] for tx in restored["years"]["2022"]["months"]["1"]["transactions"]] == [-100, 25]
        assert path.read_bytes() == original
        response = save_budget(client, restored, restored["_budgetDataset"]).json()
        assert response["errors"] == {}
        assert response["saved"] == [KEY]
        reloaded = client.get("/api/config/user-configs").json()["configs"][KEY]
        assert reloaded["years"] == restored["years"]


def test_future_replacement_identity_is_rejected_and_recoverable(tmp_path, monkeypatch):
    malformed = {
        **canonical_budget(),
        "replacementId": "future",
        "replacementCreatedAt": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat().replace("+00:00", "Z"),
    }
    assert_rejected_and_recoverable(tmp_path, monkeypatch, malformed)


def test_same_replacement_generation_preserves_ordinary_disjoint_saves():
    current = canonical_budget("dynamic")
    current.update({"replacementId": "shared", "replacementCreatedAt": "2002-01-01T00:00:00.000Z"})
    incoming = json.loads(json.dumps(current))
    for value, identity in ((current, "first"), (incoming, "second")):
        value["years"]["2026"]["months"]["1"]["transactions"] = [
            {
                "id": identity,
                "date": "2026-01-06",
                "amount": 100,
                "currency": "EUR",
                "tagItemId": None,
                "updatedAt": "2002-01-01T00:00:00.000Z",
            }
        ]
        budget_config._validate_budget_config_for_persistence(value)
    for first, second in ((current, incoming), (incoming, current)):
        merged = budget_config._merge_budget_configs(first, second)
        assert merged["replacementId"] == "shared"
        assert sorted(tx["id"] for tx in merged["years"]["2026"]["months"]["1"]["transactions"]) == ["first", "second"]


@pytest.mark.parametrize("metadata", REPLACEMENT["invalid"])
def test_invalid_replacement_identity_is_rejected_and_recoverable(tmp_path, monkeypatch, metadata):
    malformed = {**canonical_budget(), **metadata}
    assert_rejected_and_recoverable(tmp_path, monkeypatch, malformed)


@pytest.mark.parametrize("case", REPLACEMENT["cases"])
def test_whole_budget_replacement_matches_browser_in_both_orders(case):
    current = {**canonical_budget(), **case["current"]}
    incoming = {**canonical_budget(), **case["incoming"], "years": {}}
    expected = current if case["winner"] == "current" else incoming
    for first, second in ((current, incoming), (incoming, current)):
        for value in (first, second):
            budget_config._validate_budget_config_for_persistence(value)
        merged = config_store._strip_config_meta(budget_config._merge_budget_configs(first, second))
        assert merged == expected


@pytest.mark.parametrize("group_type", [[], ["income"], "Savings", "", None])
def test_invalid_legacy_group_type_with_live_items_remains_pending_repair(tmp_path, monkeypatch, group_type):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    value = canonical_budget()
    value["schemaVersion"] = 1
    value["years"]["2026"]["groups"][0]["type"] = group_type
    directory = tmp_path / "configs"
    directory.mkdir()
    path = directory / "budget.json"
    original = json.dumps(value).encode()
    path.write_bytes(original)
    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")
        assert loaded.status_code == 200
        assert loaded.json()["errors"] == {}
        restored = budget_config._prepare_budget_config_for_persistence(value, allow_legacy_repair=True)
        assert restored["schemaVersion"] == 1
        assert restored["years"]["2026"]["groups"][0]["type"] == group_type
        rejected = client.post(
            "/api/config/user-configs",
            json={"namespaceId": loaded.json()["namespaceId"], "configs": {"meridian:budget": restored}},
        )
        assert rejected.json()["errors"] == {"meridian:budget": {"code": "budget_current_retired"}}
        with pytest.raises(budget_config.BudgetConfigValidationError):
            budget_config._prepare_budget_config_for_persistence(restored)
        assert loaded.json()["budgetPreview"]["canCreate"] is False
    assert path.read_bytes() == original


def canonical_budget(kind="static"):
    year = {
        "type": kind,
        "groups": [
            {
                "name": "Income",
                "type": "income",
                "categories": [{"name": "Work", "items": [{"name": "Salary"}]}],
            }
        ],
    }
    if kind == "static":
        year["values"] = {"Salary": [100] * 12}
    else:
        year["months"] = {"1": {"transactions": [], "imports": [], "manualEntries": {}}}
    return budget_config._prepare_budget_config_for_persistence({"years": {"2026": year}})


def assert_rejected_and_recoverable(tmp_path, monkeypatch, malformed):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    directory = tmp_path / "configs"
    directory.mkdir()
    healthy = directory / "dataSource.json"
    healthy.write_text('"demo"')
    path = directory / "budget.json"
    original = json.dumps(malformed).encode()
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(malformed)
    with TestClient(api.app) as client:
        namespace = client.get("/api/config/user-configs").json()["namespaceId"]
        response = client.post(
            "/api/config/user-configs",
            json={
                "namespaceId": namespace,
                "configs": {"meridian:budget": malformed},
            },
        )
        assert response.status_code == 200
        assert response.json()["errors"] == {"meridian:budget": {"code": "budget_current_retired"}}
        assert response.json()["saved"] == []
        assert not path.exists()
        path.write_bytes(original)
        loaded = client.get("/api/config/user-configs")
        assert loaded.status_code == 200
        assert loaded.json()["budgetPreview"]["canCreate"] is False
        assert loaded.json()["configs"]["meridian:dataSource"] == "demo"
        assert "meridian:budget" not in loaded.json()["configs"]
        assert path.read_bytes() == original
        repaired = client.post(
            "/api/config/user-configs/repair",
            json={
                "namespaceId": namespace,
                "key": "meridian:budget",
                "action": "reset",
            },
        )
    assert repaired.status_code == 410
    assert repaired.json()["detail"]["code"] == "budget_current_retired"
    assert path.read_bytes() == original
    backups = list(directory.glob("budget.corrupt.*.bak"))
    assert backups == []
    assert healthy.read_text() == '"demo"'


@pytest.mark.parametrize("path", NULL_PATHS, ids=lambda path: ".".join(map(str, path)))
def test_explicit_null_is_not_absent_at_first_write_or_saved_recovery(tmp_path, monkeypatch, path):
    malformed = canonical_budget()
    target = malformed
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = None
    assert_rejected_and_recoverable(tmp_path, monkeypatch, malformed)


@pytest.mark.parametrize("identity", [[], {}, ["item"], {"id": "item"}])
def test_nested_static_identity_is_rejected_and_recoverable(tmp_path, monkeypatch, identity):
    malformed = canonical_budget()
    malformed["years"]["2026"]["valueItemIds"]["Salary"] = identity
    assert_rejected_and_recoverable(tmp_path, monkeypatch, malformed)


@pytest.mark.parametrize("identity", [[], {}])
def test_saved_nested_static_identity_never_allows_retired_reset(tmp_path, monkeypatch, identity):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    malformed = canonical_budget()
    malformed["years"]["2026"]["valueItemIds"]["Salary"] = identity
    directory = tmp_path / "configs"
    directory.mkdir()
    path = directory / "budget.json"
    original = json.dumps(malformed).encode()
    path.write_bytes(original)
    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")
        assert loaded.status_code == 200
        response = client.post(
            "/api/config/user-configs/repair",
            json={"namespaceId": loaded.json()["namespaceId"], "key": "meridian:budget", "action": "reset"},
        )
    assert response.status_code == 410
    assert response.json()["detail"]["code"] == "budget_current_retired"
    assert path.read_bytes() == original
    backups = list(directory.glob("budget.corrupt.*.bak"))
    assert backups == []


@pytest.mark.parametrize("version", ["versionless", 2])
@pytest.mark.parametrize("bad", [None, "invalid"])
@pytest.mark.parametrize(
    "field",
    [
        "groups",
        "categories",
        "items",
        "transactions",
        "imports",
        "months",
        "years",
        "values",
        "staticValueMeta",
        "valueItemIds",
        "manualEntries",
        "manualEntryMeta",
        "manualEntryItemIds",
        "tagHealthWarnings",
    ],
)
def test_malformed_containers_remain_explicitly_recoverable(tmp_path, monkeypatch, version, bad, field):
    kind = "static" if field in ("values", "staticValueMeta", "valueItemIds") else "dynamic"
    malformed = canonical_budget(kind)
    if version == "versionless":
        malformed.pop("schemaVersion")
    else:
        malformed["schemaVersion"] = version
    year = malformed["years"]["2026"]
    target = {
        "groups": year,
        "categories": year["groups"][0],
        "items": year["groups"][0]["categories"][0],
        "months": year,
        "years": malformed,
        "tagHealthWarnings": malformed,
        "values": year,
        "staticValueMeta": year,
        "valueItemIds": year,
    }.get(field)
    if target is None:
        target = year["months"]["1"]
    target[field] = bad
    assert_rejected_and_recoverable(tmp_path, monkeypatch, malformed)


@pytest.mark.parametrize("kind", ["incarnation", "orphan"])
@pytest.mark.parametrize("vector", UNICODE["cases"])
def test_unicode_identity_selects_the_same_complete_financial_authority(kind, vector):
    def replica(identity, amount):
        value = canonical_budget()
        year = value["years"]["2026"]
        year["values"]["Salary"] = [amount] * 12
        year["incarnationId"] = identity if kind == "incarnation" else "shared"
        year["incarnationCreatedAt"] = UNICODE["createdAt"]
        if kind == "orphan":
            year["groups"] = []
            year["valueItemIds"]["Salary"] = identity
        value["_mergeMeta"] = {
            "topLevel": {},
            "years": {
                "2026": {
                    "__year": UNICODE["createdAt"],
                    "months": {"1": "2001-01-01T00:00:00.000Z" if amount == 100 else "2002-01-01T00:00:00.000Z"},
                }
            },
        }
        budget_config._validate_budget_config_for_persistence(value)
        return value

    a, b = replica(vector["left"], 100), replica(vector["right"], 200)
    for left, right in [(a, b), (b, a)]:
        merged = budget_config._merge_budget_configs(left, right)
        budget_config._validate_budget_config_for_persistence(merged)
        year = merged["years"]["2026"]
        assert (year["incarnationId"] if kind == "incarnation" else year["valueItemIds"]["Salary"]) == vector["winner"]
        assert year["values"]["Salary"] == [100] * 12
        assert year["staticValueMeta"]["Salary"] == a["years"]["2026"]["staticValueMeta"]["Salary"]
        if kind == "incarnation":
            assert merged["_mergeMeta"]["years"]["2026"] == a["_mergeMeta"]["years"]["2026"]
