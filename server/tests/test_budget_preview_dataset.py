import copy
import json
import os

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.budget import config as budget_config
from server.features.budget import preview as preview_module
from server.platform import runtime, user_configs

KEY = "meridian:budget-catalog-preview"
CURRENT = "meridian:budget"


@pytest.fixture
def budget_preview(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(runtime._state, "pending_data_dir", None)
    directory = tmp_path / "configs"
    directory.mkdir()
    source = directory / "budget.json"
    source.write_text(json.dumps({"years": {}, "decimals": 0}), encoding="utf-8")
    original = source.read_bytes()
    with TestClient(api.app) as client:
        namespace = client.get("/api/config/user-configs").json()["namespaceId"]
        yield client, namespace, source, directory / "budget-catalog-preview.json", original


def create(client, namespace):
    response = client.post("/api/config/budget-preview/create", json={"namespaceId": namespace})
    assert response.status_code == 200, response.text
    return response.json()["configs"][KEY]


def save(client, namespace, value, **changes):
    body = {"namespaceId": namespace, "datasetId": value["_budgetDataset"]["id"], "config": value}
    body.update(changes)
    return client.post("/api/config/budget-preview", json=body)


def test_create_and_save_copy_preserves_original_and_all_identity(budget_preview):
    client, namespace, source, preview, original = budget_preview
    before = client.get("/api/config/user-configs").json()
    assert before["budgetPreview"]["status"] == "missing"
    assert before["budgetPreview"]["canCreate"] is True
    value = create(client, namespace)
    identity = value.pop("_budgetDataset")
    assert CURRENT not in before["configs"]
    assert before["retiredKeys"] == [CURRENT]
    assert value == preview_module._read_legacy_budget_source(source)
    assert identity["sourceFingerprint"] == budget_config._budget_source_fingerprint(value)
    value["_budgetDataset"] = identity
    value["decimals"] = 2
    response = save(client, namespace, value)
    assert response.status_code == 200
    assert response.json()["configs"][KEY]["decimals"] == 2
    assert json.loads(preview.read_text(encoding="utf-8"))["_budgetDataset"] == identity
    assert source.read_bytes() == original
    after = client.get("/api/config/user-configs").json()
    assert "sourceChanged" not in after["budgetPreview"]
    assert client.post("/api/config/budget-preview/create", json={"namespaceId": namespace}).status_code == 409


def test_deleted_copy_requires_restoring_the_same_identity_not_recreation(budget_preview):
    client, namespace, source, preview, original = budget_preview
    value = create(client, namespace)
    saved = preview.read_bytes()
    receipt = preview.with_name("budget-catalog-preview.identity.json")
    receipt_bytes = receipt.read_bytes()
    assert json.loads(receipt_bytes) == value["_budgetDataset"]
    preview.unlink()

    descriptor = client.get("/api/config/user-configs").json()["budgetPreview"]
    assert descriptor == {"status": "missing", "key": KEY, "canCreate": False}
    assert client.post("/api/config/budget-preview/create", json={"namespaceId": namespace}).status_code == 409
    assert save(client, namespace, value).status_code == 409
    assert not preview.exists()
    assert receipt.read_bytes() == receipt_bytes
    assert source.read_bytes() == original

    preview.write_bytes(saved)
    assert client.get("/api/config/user-configs").json()["budgetPreview"]["status"] == "ready"
    value["decimals"] = 2
    assert save(client, namespace, value).status_code == 200
    assert receipt.read_bytes() == receipt_bytes
    assert source.read_bytes() == original


@pytest.mark.parametrize("failure", ["missing", "corrupt", "mismatched", "symlink", "hardlink"])
def test_copy_receipt_corruption_or_alias_fails_closed(budget_preview, failure):
    client, namespace, source, preview, original = budget_preview
    value = create(client, namespace)
    before = preview.read_bytes()
    receipt = preview.with_name("budget-catalog-preview.identity.json")
    if failure == "corrupt":
        receipt.write_bytes(b"invalid synthetic identity")
    elif failure == "mismatched":
        identity = copy.deepcopy(value["_budgetDataset"])
        identity["id"] = "11111111-1111-4111-8111-111111111111"
        receipt.write_text(json.dumps(identity), encoding="utf-8")
    else:
        receipt.unlink()
        if failure == "symlink":
            receipt.symlink_to(source)
        elif failure == "hardlink":
            os.link(source, receipt)

    loaded = client.get("/api/config/user-configs").json()
    assert loaded["budgetPreview"]["status"] == "corrupt"
    assert CURRENT not in loaded["configs"]
    assert KEY not in loaded["configs"]
    assert save(client, namespace, value).status_code == 409
    assert client.post("/api/config/budget-preview/create", json={"namespaceId": namespace}).status_code == 409
    assert preview.read_bytes() == before
    assert source.read_bytes() == original


@pytest.mark.parametrize("alias", ["symlink", "hardlink"])
def test_existing_receipt_alias_never_allows_creation(budget_preview, alias):
    client, namespace, source, preview, original = budget_preview
    receipt = preview.with_name("budget-catalog-preview.identity.json")
    if alias == "symlink":
        receipt.symlink_to(source)
    else:
        os.link(source, receipt)
    descriptor = client.get("/api/config/user-configs").json()["budgetPreview"]
    assert descriptor["status"] == "missing"
    assert descriptor["canCreate"] is False
    assert client.post("/api/config/budget-preview/create", json={"namespaceId": namespace}).status_code == 409
    assert not preview.exists()
    assert receipt.read_bytes() == original
    assert source.read_bytes() == original


@pytest.mark.parametrize("failure", ["corrupt", "wrong-id", "changed-fingerprint", "changed-created-at"])
def test_preview_save_fails_closed_without_touching_current(budget_preview, failure):
    client, namespace, source, preview, original = budget_preview
    value = create(client, namespace)
    body = {}
    if failure == "corrupt":
        preview.write_bytes(b"invalid synthetic json")
    elif failure == "wrong-id":
        body["datasetId"] = "11111111-1111-4111-8111-111111111111"
    elif failure == "changed-fingerprint":
        value["_budgetDataset"]["sourceFingerprint"] = "b" * 64
    else:
        value["_budgetDataset"]["createdAt"] = "2001-01-01T00:00:00.000Z"
    before = preview.read_bytes()
    assert save(client, namespace, value, **body).status_code == 409
    assert preview.read_bytes() == before
    assert source.read_bytes() == original
    loaded = client.get("/api/config/user-configs").json()
    assert CURRENT not in loaded["configs"]
    if failure == "corrupt":
        assert loaded["budgetPreview"]["status"] == failure


def test_generic_endpoint_cannot_accept_preview_or_preview_payload_as_current(budget_preview):
    client, namespace, source, preview, original = budget_preview
    value = create(client, namespace)
    before = preview.read_bytes()
    response = client.post("/api/config/user-configs", json={"namespaceId": namespace, "configs": {KEY: value}})
    assert response.json()["errors"][KEY]["code"] == "unsupported_config_key"
    response = client.post("/api/config/user-configs", json={"namespaceId": namespace, "configs": {CURRENT: value}})
    assert response.json()["errors"][CURRENT]["code"] == "budget_current_retired"
    current = copy.deepcopy(value)
    del current["_budgetDataset"]
    assert save(client, namespace, value, config=current).status_code == 422
    assert source.read_bytes() == original
    assert preview.read_bytes() == before


@pytest.mark.parametrize("alias", ["symlink", "hardlink"])
def test_preview_cannot_alias_current(budget_preview, alias):
    client, namespace, source, preview, original = budget_preview
    value = create(client, namespace)
    preview.unlink()
    if alias == "symlink":
        preview.symlink_to(source)
    else:
        os.link(source, preview)
    assert save(client, namespace, value).status_code == 409
    loaded = client.get("/api/config/user-configs").json()
    assert loaded["budgetPreview"]["status"] == "corrupt"
    assert CURRENT not in loaded["configs"]
    assert source.read_bytes() == original


def test_retired_source_cannot_drift_through_stale_clients(budget_preview):
    client, namespace, source, preview, _original = budget_preview
    value = create(client, namespace)
    before = preview.read_bytes()
    current = copy.deepcopy(value)
    del current["_budgetDataset"]
    current["decimals"] = 2
    response = client.post("/api/config/user-configs", json={"namespaceId": namespace, "configs": {CURRENT: current}})
    assert response.json()["errors"] == {CURRENT: {"code": "budget_current_retired"}}
    assert "sourceChanged" not in client.get("/api/config/user-configs").json()["budgetPreview"]
    assert preview.read_bytes() == before


def test_wrong_namespace_and_arbitrary_destinations_reject_before_creation(budget_preview):
    client, namespace, source, preview, original = budget_preview
    wrong = "dir:v1:" + "b" * 64
    assert client.post("/api/config/budget-preview/create", json={"namespaceId": wrong}).status_code == 409
    assert (
        client.post(
            "/api/config/budget-preview/create", json={"namespaceId": namespace, "path": "budget.json"}
        ).status_code
        == 422
    )
    assert not preview.exists()
    assert source.read_bytes() == original


def test_corrupt_preview_is_not_eligible_for_destructive_repair(budget_preview):
    client, namespace, _source, preview, _original = budget_preview
    create(client, namespace)
    preview.write_bytes(b"corrupt synthetic copy")
    response = client.post(
        "/api/config/user-configs/repair", json={"namespaceId": namespace, "key": KEY, "action": "reset"}
    )
    assert response.status_code == 400
    assert preview.read_bytes() == b"corrupt synthetic copy"


def test_preview_preserves_additive_immutable_year_baseline_and_rejects_conflicts(budget_preview):
    client, namespace, source, preview, original = budget_preview
    value = create(client, namespace)
    value["years"]["2020"] = {
        "type": "dynamic",
        "groups": [],
        "months": {},
        "financialOrder": ["historical-item"],
    }
    first = save(client, namespace, value)
    assert first.status_code == 200
    stale = copy.deepcopy(first.json()["configs"][KEY])
    del stale["years"]["2020"]["financialOrder"]
    stale["_mergeMeta"] = {"years": {"2020": {"__year": "2026-01-01T00:00:00.000Z"}}}
    second = save(client, namespace, stale)
    assert second.status_code == 200
    assert second.json()["configs"][KEY]["years"]["2020"]["financialOrder"] == ["historical-item"]
    conflicting = copy.deepcopy(second.json()["configs"][KEY])
    conflicting["years"]["2020"]["financialOrder"] = ["different-baseline"]
    before = preview.read_bytes()
    response = save(client, namespace, conflicting)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "budget_catalog_conflict"
    assert preview.read_bytes() == before
    assert source.read_bytes() == original


@pytest.mark.parametrize("endpoint", ["budget-preview", "budget-preview/create"])
def test_preview_request_body_is_bounded_before_json_parsing(budget_preview, monkeypatch, endpoint):
    client, _namespace, _source, preview, _original = budget_preview
    monkeypatch.setattr(user_configs, "_USER_CONFIGS_MAX_BODY_BYTES", 64)
    response = client.post(
        f"/api/config/{endpoint}", content=b"{" + b"x" * 64, headers={"content-type": "application/json"}
    )
    assert response.status_code == 413
    assert not preview.exists()


@pytest.mark.parametrize("failure", ["missing", "corrupt-receipt", "invalid-budget", "aliased-configs"])
def test_preview_failures_keep_their_exact_responses_and_key_classification(budget_preview, tmp_path, failure):
    client, namespace, _source, preview, _original = budget_preview
    value = create(client, namespace)
    receipt = preview.with_name("budget-catalog-preview.identity.json")
    configs = preview.parent
    code = {
        "missing": "budget_preview_missing",
        "corrupt-receipt": "budget_preview_corrupt",
        "invalid-budget": "budget_preview_corrupt",
        "aliased-configs": "budget_preview_target_invalid",
    }[failure]
    if failure == "missing":
        preview.unlink()
    elif failure == "corrupt-receipt":
        receipt.write_bytes(b"invalid synthetic identity")
    elif failure == "invalid-budget":
        broken = copy.deepcopy(value)
        broken["years"] = "not a year map"
        preview.write_text(json.dumps(broken), encoding="utf-8")
    else:
        real = tmp_path / "real-configs"
        configs.rename(real)
        configs.symlink_to(real, target_is_directory=True)

    saved = save(client, namespace, value)
    assert (saved.status_code, saved.json()) == (409, {"detail": {"code": code}})
    loaded = client.get("/api/config/user-configs").json()
    if failure == "missing":
        assert KEY not in loaded.get("errors", {})
        assert loaded["budgetPreview"] == {"status": "missing", "key": KEY, "canCreate": False}
    else:
        assert loaded["errors"][KEY] == {"code": "saved_config_unreadable"}
        assert loaded["budgetPreview"] == {"status": "corrupt", "key": KEY}
    if failure == "aliased-configs":
        created = client.post("/api/config/budget-preview/create", json={"namespaceId": namespace})
        assert (created.status_code, created.json()) == (409, {"detail": {"code": code}})


def test_an_invalid_preview_target_before_create_reports_a_preview_that_cannot_be_created(budget_preview, tmp_path):
    client, _namespace, _source, preview, _original = budget_preview
    configs = preview.parent
    real = tmp_path / "real-configs"
    configs.rename(real)
    configs.symlink_to(real, target_is_directory=True)

    response = client.get("/api/config/user-configs")

    assert response.status_code == 200
    assert response.json()["errors"] == {}
    assert response.json()["budgetPreview"] == {"status": "missing", "key": KEY, "canCreate": False}
