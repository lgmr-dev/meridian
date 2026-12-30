import concurrent.futures
import copy
import hashlib
import json
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.budget import config as budget_config
from server.features.budget import promotion
from server.features.budget.catalog import capture_budget_financial_baselines
from server.platform import runtime
from tests.budget_api_helpers import KEY, create_budget

CURRENT = "meridian:budget"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(runtime._state, "pending_data_dir", None)
    with TestClient(api.app) as value:
        yield value


@pytest.mark.parametrize("initial", [None, {"years": {}, "baseCurrency": "USD", "fxRates": {}}])
def test_fresh_setup_is_explicit_validated_and_receipt_bound(client, tmp_path, initial):
    before = client.get("/api/config/user-configs").json()
    assert before["budgetPreview"] == {"key": KEY, "status": "missing", "canCreate": True, "source": "empty"}
    assert before["retiredKeys"] == [CURRENT]
    assert not (tmp_path / "configs").exists()
    created = create_budget(client, initial)
    assert created["schemaVersion"] == 2
    assert created["years"] == {}
    assert created["fxRates"] == {}
    assert created["baseCurrency"] == ("USD" if initial else "EUR")
    budget_config._validate_budget_config_for_persistence(created)
    directory = tmp_path / "configs"
    assert not (directory / "budget.json").exists()
    assert json.loads((directory / "budget-catalog-preview.identity.json").read_bytes()) == created["_budgetDataset"]
    snapshot = {path.name: path.read_bytes() for path in directory.iterdir()}
    assert client.get("/api/config/user-configs").json()["configs"][KEY] == created
    assert {path.name: path.read_bytes() for path in directory.iterdir()} == snapshot


@pytest.mark.parametrize("raw", [None, b"{invalid", b'{"years": []}', b'{"years": {}}'])
def test_retired_write_and_reset_never_create_or_change_files(client, tmp_path, raw):
    directory = tmp_path / "configs"
    if raw is not None:
        directory.mkdir()
        (directory / "budget.json").write_bytes(raw)
        directory.chmod(0o755)
    before = {path.name: path.read_bytes() for path in directory.iterdir()} if raw is not None else None
    namespace = runtime._data_namespace_id()
    response = client.post(
        "/api/config/user-configs",
        json={"namespaceId": namespace, "configs": {CURRENT: {"years": {}}}, "repairKeys": [CURRENT]},
    )
    assert response.json()["saved"] == []
    assert response.json()["errors"] == {CURRENT: {"code": "budget_current_retired"}}
    response = client.post(
        "/api/config/user-configs/repair", json={"namespaceId": namespace, "key": CURRENT, "action": "reset"}
    )
    assert response.status_code == 410
    assert response.json()["detail"]["code"] == "budget_current_retired"
    assert CURRENT not in client.get("/api/config/user-configs").json()["configs"]
    if raw is None:
        assert not directory.exists()
    else:
        assert {path.name: path.read_bytes() for path in directory.iterdir()} == before
        assert directory.stat().st_mode & 0o777 == 0o755


@pytest.mark.parametrize("state", ["corrupt", "invalid", "null", "symlink", "hardlink", "prior-receipt"])
def test_invalid_source_or_prior_receipt_cannot_initialize_fallback(client, tmp_path, state):
    directory = tmp_path / "configs"
    directory.mkdir()
    source = directory / "budget.json"
    if state == "prior-receipt":
        (directory / "budget-catalog-preview.identity.json").write_text("{}", encoding="utf-8")
    elif state in {"symlink", "hardlink"}:
        original = tmp_path / "synthetic-source.json"
        original.write_text('{"years":{}}', encoding="utf-8")
        if state == "symlink":
            source.symlink_to(original)
        else:
            os.link(original, source)
    else:
        source.write_bytes({"corrupt": b"{broken", "invalid": b'{"years":[]}', "null": b"null"}[state])
    assert client.get("/api/config/user-configs").json()["budgetPreview"]["canCreate"] is False
    response = client.post(
        "/api/config/budget-preview/create",
        json={"namespaceId": runtime._data_namespace_id(), "initialConfig": {"years": {}}},
    )
    assert response.status_code == 409
    assert not (directory / "budget-catalog-preview.json").exists()


def test_legacy_source_disallows_initial_config_and_preserves_exact_bytes(client, tmp_path):
    directory = tmp_path / "configs"
    directory.mkdir()
    source = directory / "budget.json"
    raw = b'{"years": {}, "decimals": 2}\n'
    source.write_bytes(raw)
    before = client.get("/api/config/user-configs").json()
    assert before["budgetPreview"]["source"] == "legacy"
    response = client.post(
        "/api/config/budget-preview/create",
        json={"namespaceId": runtime._data_namespace_id(), "initialConfig": {"years": {}}},
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "budget_legacy_source_present"
    created = create_budget(client)
    assert created["decimals"] == 2
    assert source.read_bytes() == raw


@pytest.mark.parametrize("legacy_state", ["invalid", "directory", "dangling-link", "canonical-link"])
def test_ready_canonical_budget_has_no_dependency_on_retired_current(client, tmp_path, legacy_state):
    created = create_budget(client)
    directory = tmp_path / "configs"
    source = directory / "budget.json"
    if legacy_state == "invalid":
        source.write_bytes(b"{invalid")
    elif legacy_state == "directory":
        source.mkdir()
    elif legacy_state == "dangling-link":
        source.symlink_to(directory / "missing.json")
    else:
        source.symlink_to(directory / "budget-catalog-preview.json")
    before = {name: (directory / name).read_bytes() for name in promotion.ARTIFACTS[1:]}
    loaded = client.get("/api/config/user-configs").json()
    assert loaded["configs"][KEY] == created
    assert loaded["budgetPreview"] == {"key": KEY, "status": "ready", "datasetId": created["_budgetDataset"]["id"]}
    assert {name: (directory / name).read_bytes() for name in promotion.ARTIFACTS[1:]} == before


@pytest.mark.parametrize("evidence", [promotion.JOURNAL, promotion.BACKUP_DIRECTORY])
def test_prior_retirement_evidence_cannot_be_reinterpreted_as_a_fresh_directory(client, tmp_path, evidence):
    directory = tmp_path / "configs"
    directory.mkdir()
    if evidence == promotion.JOURNAL:
        (directory / evidence).write_bytes(b"{}")
    else:
        (directory / evidence).mkdir()
    assert client.get("/api/config/user-configs").json()["budgetPreview"]["canCreate"] is False
    response = client.post("/api/config/budget-preview/create", json={"namespaceId": runtime._data_namespace_id()})
    assert response.status_code == 409
    assert not (directory / "budget-catalog-preview.json").exists()


@pytest.mark.parametrize("kind", ["static", "dynamic"])
def test_explicit_upgrade_captures_original_financial_parentheses_without_rewriting_records(client, tmp_path, kind):
    directory = tmp_path / "configs"
    directory.mkdir()
    year = {
        "type": kind,
        "groups": [
            {
                "name": "Income",
                "type": "income",
                "categories": [
                    {
                        "name": "Work",
                        "items": [{"name": "Salary"}, {"name": "Bonus"}],
                    }
                ],
            }
        ],
    }
    if kind == "static":
        year["values"] = {"Salary": [100] * 12, "Bonus": [0.1] * 12}
    else:
        year["months"] = {"1": {"transactions": [], "manualEntries": {"Salary": 100, "Bonus": 0.1}}}
    legacy = {"years": {"2026": year}}
    source = directory / "budget.json"
    source.write_text(json.dumps(legacy), encoding="utf-8")
    before = source.read_bytes()
    normalized = budget_config._prepare_budget_config_for_persistence(legacy)
    created = create_budget(client)
    created_year = created["years"]["2026"]
    source_year = normalized["years"]["2026"]
    expected_ids = [item["id"] for item in source_year["groups"][0]["categories"][0]["items"]]
    assert created_year["financialOrder"] == expected_ids
    assert created_year["catalogLineage"]["sourceGroups"] == source_year["groups"]
    assert [row["itemId"] for row in created_year["catalogLineage"]["assignments"]] == expected_ids
    assert all(row["catalogId"] is None for row in created_year["catalogLineage"]["assignments"])
    assert {
        key: value for key, value in created_year.items() if key not in {"financialOrder", "catalogLineage"}
    } == source_year
    assert source.read_bytes() == before
    budget_config._validate_budget_config_for_persistence(created)


def test_baseline_capture_preserves_existing_reviewed_identity_and_financial_order():
    value = {"years": {"2026": {"type": "dynamic", "groups": [], "months": {}}}}
    captured = capture_budget_financial_baselines(value, mapping_id="reviewed-initial-mapping")
    original = copy.deepcopy(captured)
    assert capture_budget_financial_baselines(captured, mapping_id="later-setup") == original
    assert captured == original


@pytest.fixture
def artifacts(client, tmp_path):
    directory = tmp_path / "configs"
    directory.mkdir()
    (directory / "budget.json").write_bytes(b'{"years": {}, "decimals": 2}\n')
    create_budget(client)
    raw = {name: (directory / name).read_bytes() for name in promotion.ARTIFACTS}
    fingerprints = {name: hashlib.sha256(value).hexdigest() for name, value in raw.items()}
    (directory / "unrelated.json").write_bytes(b"not part of Budget")
    return directory, raw, fingerprints


def test_offline_retirement_preserves_exact_backups_identity_and_unrelated_data(artifacts):
    directory, raw, fingerprints = artifacts
    result = promotion.retire_legacy_budget(directory, fingerprints)
    assert result["status"] == "complete"
    assert not (directory / "budget.json").exists()
    for name, value in raw.items():
        assert (directory / promotion.BACKUP_DIRECTORY / name).read_bytes() == value
    for name in promotion.ARTIFACTS[1:]:
        assert (directory / name).read_bytes() == raw[name]
    assert (directory / "unrelated.json").read_bytes() == b"not part of Budget"
    snapshot = {path: path.read_bytes() for path in directory.rglob("*.json")}
    assert promotion.retire_legacy_budget(directory, fingerprints) == result
    assert {path: path.read_bytes() for path in directory.rglob("*.json")} == snapshot


@pytest.mark.parametrize(
    ("target", "failure"),
    [
        ("budget.json", "hash"),
        ("budget.json", "symlink"),
        ("budget.json", "hardlink"),
        ("budget-catalog-preview.json", "hash"),
        ("budget-catalog-preview.json", "hardlink"),
        ("budget-catalog-preview.identity.json", "hash"),
    ],
)
def test_offline_retirement_rejects_changed_or_aliased_artifacts(artifacts, target, failure):
    directory, raw, fingerprints = artifacts
    path = directory / target
    if failure == "hash":
        fingerprints[target] = "0" * 64
    else:
        alternate = directory.parent / "synthetic-alias.json"
        alternate.write_bytes(raw[target])
        path.unlink()
        if failure == "symlink":
            path.symlink_to(alternate)
        else:
            os.link(alternate, path)
    with pytest.raises(promotion.BudgetRetirementError):
        promotion.retire_legacy_budget(directory, fingerprints)
    assert (directory / "budget.json").read_bytes() == raw["budget.json"]
    assert not (directory / promotion.JOURNAL).exists()


@pytest.mark.parametrize("stage", ["backup", "prepared-journal", "unlink", "complete-journal"])
def test_offline_retirement_interruption_is_recoverable_and_idempotent(artifacts, monkeypatch, stage):
    directory, raw, fingerprints = artifacts
    real_replace, real_unlink = os.replace, Path.unlink

    def interrupted_replace(source, destination):
        destination = Path(destination)
        status = json.loads(Path(source).read_bytes()).get("status") if destination.name == promotion.JOURNAL else None
        if (
            (stage == "backup" and destination.parent.name == promotion.BACKUP_DIRECTORY)
            or (stage == "prepared-journal" and status == "prepared")
            or (stage == "complete-journal" and status == "complete")
        ):
            raise OSError("synthetic interrupted publication")
        real_replace(source, destination)

    def interrupted_unlink(path, *args, **kwargs):
        if stage == "unlink" and path == directory / "budget.json":
            raise OSError("synthetic interrupted removal")
        return real_unlink(path, *args, **kwargs)

    with monkeypatch.context() as boundary:
        boundary.setattr(os, "replace", interrupted_replace)
        boundary.setattr(Path, "unlink", interrupted_unlink)
        with pytest.raises(promotion.BudgetRetirementError):
            promotion.retire_legacy_budget(directory, fingerprints)
    for name in promotion.ARTIFACTS[1:]:
        assert (directory / name).read_bytes() == raw[name]
    source = directory / "budget.json"
    backup = directory / promotion.BACKUP_DIRECTORY / "budget.json"
    assert (source.read_bytes() if source.exists() else backup.read_bytes()) == raw["budget.json"]
    assert promotion.retire_legacy_budget(directory, fingerprints)["status"] == "complete"


def test_two_offline_retirements_share_supported_writer_locks(artifacts):
    directory, raw, fingerprints = artifacts
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: promotion.retire_legacy_budget(directory, fingerprints), range(2)))
    assert results[0] == results[1]
    assert results[0]["status"] == "complete"
    assert (directory / promotion.BACKUP_DIRECTORY / "budget.json").read_bytes() == raw["budget.json"]


def test_corrupt_retirement_journal_never_authorizes_removal(artifacts):
    directory, raw, fingerprints = artifacts
    (directory / promotion.JOURNAL).write_bytes(b"{invalid")
    with pytest.raises(promotion.BudgetRetirementError):
        promotion.retire_legacy_budget(directory, fingerprints)
    assert (directory / "budget.json").read_bytes() == raw["budget.json"]


@pytest.mark.parametrize(
    ("target", "alias"),
    [
        ("budget.lock", "symlink"),
        ("budget.lock", "hardlink"),
        ("budget-catalog-preview.lock", "symlink"),
        ("budget-catalog-preview.lock", "hardlink"),
        (promotion.JOURNAL, "hardlink"),
    ],
)
def test_retirement_metadata_aliases_never_mutate_other_files(artifacts, target, alias):
    directory, raw, fingerprints = artifacts
    victim = directory.parent / "unrelated-private-fixture.json"
    victim.write_bytes(b"not Budget metadata")
    victim.chmod(0o644)
    path = directory / target
    path.unlink(missing_ok=True)
    if alias == "symlink":
        path.symlink_to(victim)
    else:
        os.link(victim, path)
    with pytest.raises(promotion.BudgetRetirementError):
        promotion.retire_legacy_budget(directory, fingerprints)
    assert victim.read_bytes() == b"not Budget metadata"
    assert victim.stat().st_mode & 0o777 == 0o644
    assert (directory / "budget.json").read_bytes() == raw["budget.json"]


@pytest.mark.parametrize("which", ["configs", "backup"])
def test_retirement_rejects_directory_aliases(artifacts, which):
    directory, raw, fingerprints = artifacts
    if which == "configs":
        alias = directory.parent / "alias"
        alias.symlink_to(directory, target_is_directory=True)
        target = alias
    else:
        other = directory.parent / "unrelated-directory"
        other.mkdir()
        (directory / promotion.BACKUP_DIRECTORY).symlink_to(other, target_is_directory=True)
        target = directory
    with pytest.raises(promotion.BudgetRetirementError):
        promotion.retire_legacy_budget(target, fingerprints)
    assert (directory / "budget.json").read_bytes() == raw["budget.json"]


def test_retirement_fsync_failure_preserves_recovery_then_resumes(artifacts, monkeypatch):
    directory, raw, fingerprints = artifacts
    real_fsync = os.fsync
    failed = False

    def fail_backup_durability(descriptor):
        nonlocal failed
        if not failed and (directory / promotion.BACKUP_DIRECTORY / "budget.json").exists():
            failed = True
            raise OSError("synthetic failed durability barrier")
        return real_fsync(descriptor)

    with monkeypatch.context() as boundary:
        boundary.setattr(os, "fsync", fail_backup_durability)
        with pytest.raises(promotion.BudgetRetirementError):
            promotion.retire_legacy_budget(directory, fingerprints)
    assert failed
    assert (directory / "budget.json").read_bytes() == raw["budget.json"]
    assert not (directory / promotion.JOURNAL).exists()
    assert promotion.retire_legacy_budget(directory, fingerprints)["status"] == "complete"


@pytest.mark.parametrize("target", promotion.ARTIFACTS)
def test_matching_fingerprint_does_not_bypass_financial_or_receipt_validation(artifacts, target):
    directory, raw, fingerprints = artifacts
    invalid = b'{"years": []}' if target == "budget.json" else b"{}"
    (directory / target).write_bytes(invalid)
    fingerprints[target] = hashlib.sha256(invalid).hexdigest()
    with pytest.raises(promotion.BudgetRetirementError):
        promotion.retire_legacy_budget(directory, fingerprints)
    assert (directory / "budget.json").exists()
    assert not (directory / promotion.JOURNAL).exists()


def test_cleanup_cannot_resume_when_canonical_changed_after_backup(artifacts, monkeypatch):
    directory, raw, fingerprints = artifacts
    real_unlink = Path.unlink

    def fail_removal(path, *args, **kwargs):
        if path == directory / "budget.json":
            raise OSError("synthetic failure before retirement")
        return real_unlink(path, *args, **kwargs)

    with monkeypatch.context() as boundary:
        boundary.setattr(Path, "unlink", fail_removal)
        with pytest.raises(promotion.BudgetRetirementError):
            promotion.retire_legacy_budget(directory, fingerprints)
    canonical = directory / "budget-catalog-preview.json"
    updated = json.loads(canonical.read_bytes())
    updated["decimals"] = 1
    canonical.write_text(json.dumps(updated), encoding="utf-8")
    with pytest.raises(promotion.BudgetRetirementError):
        promotion.retire_legacy_budget(directory, fingerprints)
    assert (directory / "budget.json").read_bytes() == raw["budget.json"]
    assert json.loads(canonical.read_bytes())["decimals"] == 1
