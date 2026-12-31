import json
import os
import stat
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.budget import config as budget_config
from server.features.retirement import routes as retirement_routes
from server.platform import config_store, runtime, user_configs
from tests.budget_api_helpers import KEY, create_budget, save_budget

_BUDGET_LEGACY_ID_VECTORS = json.loads(
    (Path(__file__).parents[2] / "tests" / "fixtures" / "budget_legacy_id_vectors.json").read_text(encoding="utf-8")
)


@pytest.fixture(autouse=True)
def _bind_testclient_user_config_posts(monkeypatch):
    original_post = TestClient.post

    def namespace_bound_post(client, url, *args, **kwargs):
        payload = kwargs.get("json")
        if url in {"/api/config/user-configs", "/api/config/user-configs/repair"} and isinstance(payload, dict):
            kwargs["json"] = {"namespaceId": runtime._data_namespace_id(), **payload}
        return original_post(client, url, *args, **kwargs)

    monkeypatch.setattr(TestClient, "post", namespace_bound_post)


@pytest.mark.parametrize(
    ("body", "expected_status"),
    [(b"{" + b"x" * 63, 422), (b"{" + b"x" * 64, 413)],
)
def test_user_configs_bounds_body_before_json_materialization(monkeypatch, body, expected_status):
    monkeypatch.setattr(user_configs, "_USER_CONFIGS_MAX_BODY_BYTES", 64)
    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            content=body,
            headers={"content-type": "application/json"},
        )
    assert response.status_code == expected_status


def test_user_configs_bounds_chunked_body_without_content_length(monkeypatch):
    monkeypatch.setattr(user_configs, "_USER_CONFIGS_MAX_BODY_BYTES", 64)
    chunks = (chunk for chunk in (b"{" + b"x" * 30, b"x" * 34))

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            content=chunks,
            headers={"content-type": "application/json"},
        )

    assert response.status_code == 413


def _assert_config_response(response, expected):
    payload = response.json()
    assert payload["namespaceId"] == runtime._data_namespace_id()
    if "saved" in payload:
        assert set(payload["configs"]) == set(payload["saved"])
        for key, committed in payload["configs"].items():
            assert committed == _read_json(
                Path(runtime.get_data_dir()) / "configs" / f"{key.removeprefix('meridian:')}.json"
            )
    if "issues" in payload:
        assert set(payload["issues"]) == set(payload["errors"])
    if "budgetPreview" in payload:
        assert payload["budgetPreview"]["key"] == KEY
        assert payload["budgetPreview"]["status"] in {"missing", "ready", "corrupt"}
        assert "sourceChanged" not in payload["budgetPreview"]
    if "retiredKeys" in payload:
        assert payload["retiredKeys"] == ["meridian:budget"]
    extra_transport = {"namespaceId", "configs", "issues", "errors", "budgetPreview", "retiredKeys"} - set(expected)
    assert {key: value for key, value in payload.items() if key not in extra_transport} == expected


def _read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _signal_lock_contention(monkeypatch) -> threading.Event:
    contended = threading.Event()
    real_try_lock = config_store._try_config_lock

    def try_lock(fd):
        acquired = real_try_lock(fd)
        if not acquired:
            contended.set()
        return acquired

    monkeypatch.setattr(config_store, "_try_config_lock", try_lock)
    return contended


@pytest.mark.parametrize(
    "vector",
    _BUDGET_LEGACY_ID_VECTORS,
    ids=[vector["name"] for vector in _BUDGET_LEGACY_ID_VECTORS],
)
def test_budget_legacy_ids_match_the_shared_cross_runtime_vectors(vector):
    assert budget_config._budget_legacy_id_parts(vector["parts"]) == vector["payload"]
    assert budget_config._budget_legacy_id(vector["kind"], *vector["parts"]) == vector["expectedId"]


def test_budget_merge_tie_key_matches_the_browser_ascii_contract():
    assert budget_config._budget_merge_tie_key({"z": [1, True, None], "é": "😀"}) == (
        'o{"\\u00e9":s"\\ud83d\\ude00","z":a[d1,b1,n]}'
    )


def test_atomic_json_pairs_are_utf8_under_a_non_utf8_default_locale(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    real_read_text = Path.read_text

    def read_text_with_cp1252_default(path, encoding=None, errors=None):
        return real_read_text(
            path,
            encoding=encoding or "cp1252",
            errors=errors,
        )

    monkeypatch.setattr(Path, "read_text", read_text_with_cp1252_default)
    multilingual = "João — 漢字 — e\u0301 — 😀"

    settings_path = tmp_path / "settings.json"
    config_store._atomic_write_json(settings_path, {"label": multilingual})
    assert runtime._read_json_object(settings_path, "settings") == {"label": multilingual}
    settings_path.write_bytes(b"\xff")
    with pytest.raises(RuntimeError, match="settings could not be read as JSON"):
        runtime._read_json_object(settings_path, "settings")

    retirement_routes._save_scenarios([{"id": "sc-1", "name": multilingual}])
    loaded_scenarios = retirement_routes._load_scenarios()
    assert loaded_scenarios[0]["id"] == "sc-1"
    assert loaded_scenarios[0]["name"] == multilingual

    budget = {
        "schemaVersion": 2,
        "baseCurrency": "EUR",
        "fxRates": {},
        "fxRatesByDate": {},
        "decimals": 0,
        "availableTags": [multilingual],
        "tagHealthWarnings": [],
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "years": {},
    }
    with TestClient(api.app) as client:
        identity = create_budget(client, budget)["_budgetDataset"]
        saved = save_budget(client, budget, identity)
        _assert_config_response(saved, {"saved": [KEY], "errors": {}})
        loaded = client.get("/api/config/user-configs")
        merged = save_budget(client, budget, identity, version=2)

    assert loaded.json()["configs"][KEY]["availableTags"] == [multilingual]
    _assert_config_response(merged, {"saved": [KEY], "errors": {}})


def test_atomic_write_json_writes_and_cleans_temp_file(tmp_path):
    path = tmp_path / "config.json"

    config_store._atomic_write_json(path, {"ok": True})

    assert _read_json(path) == {"ok": True}
    assert list(tmp_path.glob("config.json.tmp.*")) == []
    assert path.stat().st_mode & 0o777 == 0o600


def test_atomic_write_json_keeps_existing_content_on_replace_failure(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"old": True}))

    def fail_replace(_tmp, _path):
        raise RuntimeError("interrupted")

    monkeypatch.setattr(os, "replace", fail_replace)

    try:
        config_store._atomic_write_json(path, {"new": True})
    except RuntimeError:
        pass

    assert _read_json(path) == {"old": True}
    assert list(tmp_path.glob("config.json.tmp.*")) == []


@pytest.mark.skipif(os.name == "nt", reason="Windows does not expose directory fsync")
def test_sync_existing_file_flushes_file_and_parent_before_noop_ack(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text('{"durable": true}')
    events = []
    real_fsync = os.fsync

    def record_fsync(descriptor):
        kind = "directory" if stat.S_ISDIR(os.fstat(descriptor).st_mode) else "file"
        events.append(f"fsync-{kind}")
        return real_fsync(descriptor)

    monkeypatch.setattr(os, "fsync", record_fsync)

    config_store._sync_existing_file_durably(path)

    assert events == ["fsync-file", "fsync-directory"]


@pytest.mark.skipif(os.name == "nt", reason="POSIX directory fsync ordering")
def test_atomic_write_json_flushes_file_then_replace_then_directory(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    events = []
    real_fsync = os.fsync
    real_replace = os.replace

    def tracked_fsync(fd):
        events.append("directory-fsync" if stat.S_ISDIR(os.fstat(fd).st_mode) else "file-fsync")
        real_fsync(fd)

    def tracked_replace(source, destination):
        events.append("replace")
        real_replace(source, destination)

    monkeypatch.setattr(os, "fsync", tracked_fsync)
    monkeypatch.setattr(os, "replace", tracked_replace)

    config_store._atomic_write_json(path, {"durable": True})

    assert events == ["file-fsync", "replace", "directory-fsync"]
    assert _read_json(path) == {"durable": True}


@pytest.mark.skipif(os.name == "nt", reason="POSIX directory fsync failure injection")
def test_atomic_write_json_does_not_acknowledge_directory_fsync_failure(tmp_path, monkeypatch):
    path = tmp_path / "config.json"
    path.write_text(json.dumps({"old": True}))
    real_fsync = os.fsync

    def fail_directory_fsync(fd):
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            raise OSError("synthetic directory flush failure")
        real_fsync(fd)

    monkeypatch.setattr(os, "fsync", fail_directory_fsync)

    with pytest.raises(OSError, match="synthetic directory flush failure"):
        config_store._atomic_write_json(path, {"new": True})

    assert list(tmp_path.glob("config.json.tmp.*")) == []


@pytest.mark.skipif(os.name == "nt", reason="POSIX namespace durability ordering")
def test_first_config_save_durably_commits_directory_and_keeps_stable_lock(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    events = []
    real_fsync = os.fsync
    real_replace = os.replace

    def tracked_fsync(fd):
        events.append("directory-fsync" if stat.S_ISDIR(os.fstat(fd).st_mode) else "file-fsync")
        real_fsync(fd)

    def tracked_replace(source, destination):
        events.append(f"replace:{Path(destination).name}")
        real_replace(source, destination)

    monkeypatch.setattr(os, "fsync", tracked_fsync)
    monkeypatch.setattr(os, "replace", tracked_replace)

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:retirement": {"start": 2026}}, "deviceId": "synthetic"},
        )

    assert response.status_code == 200
    replace_index = events.index("replace:retirement.json")
    assert "directory-fsync" in events[replace_index + 1 :]
    assert (tmp_path / "configs" / "retirement.lock").is_file()


def test_config_lock_release_keeps_rendezvous_inode_reusable(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    with TestClient(api.app) as client:
        first = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:retirement": {"start": 2026}}, "deviceId": "synthetic"},
        )
        lock = tmp_path / "configs" / "retirement.lock"
        first_inode = lock.stat().st_ino
        second = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:retirement": {"start": 2027}}, "deviceId": "synthetic"},
        )

    assert first.status_code == 200
    assert second.status_code == 200
    assert lock.stat().st_ino == first_inode


def test_save_user_configs_writes_meta_for_every_key(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    with TestClient(api.app) as client:
        resp = client.post(
            "/api/config/user-configs",
            json={
                "configs": {
                    "meridian:retirement": {"start": 2026},
                    "meridian:networth": {"snapshots": []},
                },
                "deviceId": "dev-a",
                "versions": {"meridian:retirement": 7, "meridian:networth": 8},
            },
        )

    assert resp.status_code == 200
    retirement = _read_json(tmp_path / "configs" / "retirement.json")
    networth = _read_json(tmp_path / "configs" / "networth.json")
    assert retirement["_meta"]["deviceId"] == "dev-a"
    assert retirement["_meta"]["version"] == 7
    assert time.strptime(retirement["_meta"]["writtenAt"], "%Y-%m-%dT%H:%M:%S.%fZ")
    assert networth["_meta"]["deviceId"] == "dev-a"
    assert networth["_meta"]["version"] == 8
    assert resp.json()["configs"]["meridian:networth"] == networth


def test_networth_post_rejects_impossible_cashflow_date_atomically(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    payload = {
        "schemaVersion": 1,
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "snapshots": [
            {
                "id": "snapshot-a",
                "date": "2026-01-31",
                "label": "31/01/2026",
                "accounts": [],
                "cashflows": [
                    {
                        "id": "cashflow-a",
                        "date": "2026-01-00",
                        "amount": 100,
                        "currency": "EUR",
                    }
                ],
            }
        ],
    }

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:networth": payload}, "deviceId": "dev-a"},
        )

    assert response.status_code == 422
    assert response.json()["detail"] == {
        "code": "config_invalid",
        "key": "meridian:networth",
    }
    assert not (tmp_path / "configs" / "networth.json").exists()


def test_networth_post_accepts_duplicate_snapshot_after_date_bound_fx_is_invalidated(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    original = {
        "id": "snapshot-a",
        "date": "2026-01-31",
        "label": "31/01/2026",
        "accounts": [],
        "cashflows": [],
        "fxRates": {
            "EUR/USD": {
                "rate": 1.1,
                "pair": "EUR/USD",
                "targetCurrency": "USD",
                "requestedDate": "2026-01-31",
                "date": "2026-01-30",
            }
        },
    }
    duplicate = {
        **original,
        "id": "snapshot-b",
        "date": "2026-02-28",
        "label": "28/02/2026",
        "fxRates": {},
    }
    payload = {
        "schemaVersion": 1,
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR", "USD"],
        "availableTags": [],
        "availableAssetClasses": [],
        "groupTagWeights": {},
        "snapshots": [original, duplicate],
    }

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:networth": payload}, "deviceId": "dev-a"},
        )

    assert response.status_code == 200
    committed = response.json()["configs"]["meridian:networth"]
    committed_duplicate = next(item for item in committed["snapshots"] if item["id"] == "snapshot-b")
    assert committed_duplicate["fxRates"] == {}
    assert _read_json(tmp_path / "configs" / "networth.json") == committed


def test_networth_post_commits_canonical_legacy_ownership_shape(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    payload = {
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "groupSplits": {"Joint": {"Alex": 0.5, "Partner": 0.5}},
        "snapshots": [
            {
                "id": "snapshot-a",
                "date": "2026-01-31",
                "accounts": [
                    {
                        "id": "account-a",
                        "person": "Joint",
                        "category": "Broker",
                        "assetClasses": [],
                    }
                ],
                "cashflows": [],
                "groupTags": {},
            }
        ],
    }

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:networth": payload}, "deviceId": "dev-a"},
        )

    assert response.status_code == 200
    committed = response.json()["configs"]["meridian:networth"]
    assert committed["schemaVersion"] == 1
    assert committed["groupTagWeights"] == {"Joint": {"Alex": 0.5, "Partner": 0.5}}
    assert "groupSplits" not in committed
    assert committed["snapshots"][0]["groupTags"] == {"Joint": ["Alex", "Partner"]}
    assert _read_json(tmp_path / "configs" / "networth.json") == committed


def test_user_configs_fail_closed_on_corrupt_networth(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    path = configs_dir / "networth.json"
    path.write_text('{"snapshots":')
    (configs_dir / "budget.json").write_text(json.dumps({"marker": "healthy"}))

    with TestClient(api.app) as client:
        healthy_budget = create_budget(client)
        loaded = client.get("/api/config/user-configs")
        saved = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:networth": {"snapshots": []}}, "deviceId": "dev-a"},
        )
        unchanged_after_saved = path.read_text()
        repaired = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": {"snapshots": []}},
                "deviceId": "dev-a",
                "repairKeys": ["meridian:networth"],
            },
        )

    assert loaded.status_code == 200
    _assert_config_response(
        loaded,
        {
            "namespaceId": runtime._data_namespace_id(),
            "configs": {KEY: healthy_budget},
            "issues": {"meridian:networth": {"code": "config_corrupt", "key": "meridian:networth"}},
        },
    )
    assert saved.status_code == 409
    assert saved.json()["detail"] == {"code": "config_corrupt", "key": "meridian:networth"}
    assert unchanged_after_saved == '{"snapshots":'
    assert repaired.status_code == 200
    assert _read_json(path)["snapshots"] == []
    quarantined = list(configs_dir.glob("networth.corrupt-*.json"))
    assert len(quarantined) == 1
    assert quarantined[0].read_text() == '{"snapshots":'
    assert quarantined[0].stat().st_mode & 0o777 == 0o600


def test_networth_repair_rejects_late_delivery_and_persists_ordering_watermark(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    def payload(account_name):
        return {
            "schemaVersion": 1,
            "baseCurrency": "EUR",
            "displayCurrencies": ["EUR"],
            "availableTags": [],
            "availableAssetClasses": [],
            "groupTagWeights": {},
            "snapshots": [
                {
                    "id": "snapshot-a",
                    "date": "2026-01-31",
                    "label": "31/01/2026",
                    "accounts": [
                        {
                            "id": "account-a",
                            "name": account_name,
                            "person": "Synthetic",
                            "category": "Broker",
                            "assetClasses": [],
                        }
                    ],
                    "cashflows": [],
                    "groupTags": {},
                    "groupTagWeights": {},
                    "categoryTags": {},
                    "categoryAssetClasses": {},
                    "fxRates": {},
                }
            ],
        }

    with TestClient(api.app) as client:
        newer = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": payload("newer repair")},
                "deviceId": "repair-device",
                "versions": {"meridian:networth": 2},
                "repairKeys": ["meridian:networth"],
            },
        )
        watermark = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": payload("newer repair")},
                "deviceId": "repair-device",
                "versions": {"meridian:networth": 4},
                "repairKeys": ["meridian:networth"],
            },
        )
        stale = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": payload("late stale repair")},
                "deviceId": "repair-device",
                "versions": {"meridian:networth": 3},
                "repairKeys": ["meridian:networth"],
            },
        )

    assert newer.status_code == 200
    assert watermark.status_code == 200
    assert stale.status_code == 200
    committed = _read_json(tmp_path / "configs" / "networth.json")
    assert committed["snapshots"][0]["accounts"][0]["name"] == "newer repair"
    assert committed["_meta"]["version"] == 4
    assert stale.json()["configs"]["meridian:networth"] == committed


def test_networth_post_ack_and_reload_converge_cross_class_holding_moves(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    def relocated(asset_class_id, timestamp):
        classes = [
            {
                "id": class_id,
                "name": class_id,
                "target": 100 if class_id == asset_class_id else 0,
                "holdings": (
                    [
                        {
                            "id": "holding-1",
                            "ticker": "SYN",
                            "currency": "EUR",
                            "qty": 1,
                            "currentValue": 100,
                            "costBasis": 80,
                            "costBasisKnown": True,
                            "target": 100,
                        }
                    ]
                    if class_id == asset_class_id
                    else []
                ),
            }
            for class_id in ("class-a", "class-b", "class-c")
        ]
        return {
            "schemaVersion": 1,
            "baseCurrency": "EUR",
            "displayCurrencies": ["EUR"],
            "availableTags": [],
            "availableAssetClasses": ["class-a", "class-b", "class-c"],
            "groupTagWeights": {},
            "snapshots": [
                {
                    "id": "snapshot-1",
                    "date": "2026-01-31",
                    "label": "31/01/2026",
                    "totals": {"EUR": 100},
                    "accounts": [
                        {
                            "id": "account-1",
                            "name": "Synthetic",
                            "person": "Synthetic",
                            "category": "Broker",
                            "baseCurrency": "EUR",
                            "cash": 0,
                            "cashCurrency": "EUR",
                            "assetClasses": classes,
                        }
                    ],
                    "cashflows": [],
                    "groupTags": {},
                    "groupTagWeights": {},
                    "categoryTags": {},
                    "categoryAssetClasses": {},
                    "fxRates": {},
                }
            ],
            "_mergeMeta": {
                "holdingLocations": {
                    "snapshot-1": {"account-1": {"holding-1": {"assetClassId": asset_class_id, "timestamp": timestamp}}}
                }
            },
        }

    with TestClient(api.app) as client:
        first = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": relocated("class-b", "nwts:100")},
                "deviceId": "device-a",
                "versions": {"meridian:networth": 1},
            },
        )
        second = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": relocated("class-c", "nwts:101")},
                "deviceId": "device-b",
                "versions": {"meridian:networth": 1},
            },
        )
        reloaded = client.get("/api/config/user-configs")

    assert first.status_code == 200
    assert second.status_code == 200
    assert reloaded.status_code == 200
    acknowledged = second.json()["configs"]["meridian:networth"]
    persisted = reloaded.json()["configs"]["meridian:networth"]
    assert acknowledged == persisted
    live_classes = [
        asset_class["id"]
        for asset_class in persisted["snapshots"][0]["accounts"][0]["assetClasses"]
        if asset_class["holdings"]
    ]
    assert live_classes == ["class-c"]
    assert persisted["snapshots"][0]["totals"]["EUR"] == 100


def test_user_configs_get_reports_every_corrupt_key_and_returns_healthy_configs(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    (configs_dir / "networth.json").write_text('{"snapshots":')
    (configs_dir / "budget-catalog-preview.json").write_text("{")
    (configs_dir / "retirement.json").write_text(json.dumps({"marker": "healthy"}))

    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")

    assert loaded.status_code == 200
    _assert_config_response(
        loaded,
        {
            "namespaceId": runtime._data_namespace_id(),
            "configs": {"meridian:retirement": {"marker": "healthy"}},
            "issues": {
                "meridian:networth": {"code": "config_corrupt", "key": "meridian:networth"},
                KEY: {"code": "config_corrupt", "key": KEY},
            },
        },
    )


def test_user_configs_reject_invalid_networth_shape(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:networth": {"snapshots": {}}}, "deviceId": "dev-a"},
        )

    assert response.status_code == 422
    assert response.json()["detail"] == {"code": "config_invalid", "key": "meridian:networth"}
    assert not (tmp_path / "configs" / "networth.json").exists()


def test_user_configs_reject_and_fail_closed_on_malformed_networth_hierarchy(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    invalid = {
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "availableTags": {},
        "snapshots": [],
    }

    with TestClient(api.app) as client:
        rejected = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:networth": invalid}, "deviceId": "dev-a"},
        )
        configs_dir = tmp_path / "configs"
        configs_dir.mkdir(exist_ok=True)
        (configs_dir / "networth.json").write_text(json.dumps(invalid))
        loaded = client.get("/api/config/user-configs")

    assert rejected.status_code == 422
    assert rejected.json()["detail"] == {"code": "config_invalid", "key": "meridian:networth"}
    assert loaded.status_code == 200
    _assert_config_response(
        loaded,
        {
            "namespaceId": runtime._data_namespace_id(),
            "configs": {},
            "issues": {"meridian:networth": {"code": "config_corrupt", "key": "meridian:networth"}},
        },
    )


def test_user_configs_accept_legacy_networth_without_schema_version(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={
                "configs": {
                    "meridian:networth": {
                        "baseCurrency": "EUR",
                        "displayCurrencies": ["EUR"],
                        "snapshots": [],
                    }
                },
                "deviceId": "dev-a",
            },
        )

    assert response.status_code == 200
    assert _read_json(tmp_path / "configs" / "networth.json")["snapshots"] == []


def test_user_configs_reject_future_schema_and_string_financial_values(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    payloads = [
        {"schemaVersion": 2, "snapshots": []},
        {
            "schemaVersion": 1,
            "displayCurrencies": ["EUR"],
            "snapshots": [
                {
                    "id": "snap-1",
                    "date": "2026-05-31",
                    "accounts": [{"id": "acct-1", "EUR": "100", "assetClasses": []}],
                    "cashflows": [],
                }
            ],
        },
    ]

    with TestClient(api.app) as client:
        responses = [
            client.post(
                "/api/config/user-configs",
                json={"configs": {"meridian:networth": payload}, "deviceId": "dev-a"},
            )
            for payload in payloads
        ]

    assert [response.status_code for response in responses] == [422, 422]
    assert not (tmp_path / "configs" / "networth.json").exists()


def test_user_config_corruption_is_explicit_and_never_overwritten(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    path = configs_dir / "retirement.json"
    path.write_bytes(b'{"broken":')
    before = path.read_bytes()

    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")
        saved = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:retirement": {"schemaVersion": 2}},
                "deviceId": "dev-a",
                "versions": {"meridian:retirement": 2},
            },
        )

    assert loaded.status_code == 200
    assert loaded.json()["issues"] == {
        "meridian:retirement": {
            "code": "config_corrupt",
            "key": "meridian:retirement",
        }
    }
    assert saved.status_code == 409
    assert saved.json()["detail"] == {
        "code": "config_corrupt",
        "key": "meridian:retirement",
    }
    assert path.read_bytes() == before


def test_user_config_read_failure_is_explicit_and_never_overwritten(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    path = configs_dir / "retirement.json"
    path.write_text(json.dumps({"schemaVersion": 2}))
    before = path.read_bytes()
    original_read_text = Path.read_text

    def fail_config_read(target, *args, **kwargs):
        if target == path:
            raise PermissionError("synthetic unreadable config")
        return original_read_text(target, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", fail_config_read)
    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")
        saved = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:retirement": {"schemaVersion": 2}},
                "deviceId": "dev-a",
                "versions": {"meridian:retirement": 2},
            },
        )

    assert loaded.status_code == 200
    assert loaded.json()["issues"] == {
        "meridian:retirement": {
            "code": "config_corrupt",
            "key": "meridian:retirement",
        }
    }
    assert saved.status_code == 409
    assert saved.json()["detail"] == {
        "code": "config_corrupt",
        "key": "meridian:retirement",
    }
    assert path.read_bytes() == before


def test_user_config_merge_and_write_are_one_locked_transaction(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    path = configs_dir / "retirement.json"
    path.write_text(
        json.dumps(
            {
                "marker": "v1",
                "_meta": {"deviceId": "dev-1", "writtenAt": None, "version": 1},
            }
        )
    )

    original_atomic_write = config_store._atomic_write_json
    version_three_entered = threading.Event()
    release_version_three = threading.Event()

    def delayed_atomic_write(target, payload, *, mode=0o600):
        if payload.get("_meta", {}).get("version") == 3:
            version_three_entered.set()
            assert release_version_three.wait(timeout=2)
        original_atomic_write(target, payload, mode=mode)

    monkeypatch.setattr(config_store, "_atomic_write_json", delayed_atomic_write)
    stale_blocked = _signal_lock_contention(monkeypatch)
    errors = []

    def save(version):
        try:
            user_configs.save_user_configs(
                user_configs.UserConfigsRequest(
                    configs={"meridian:retirement": {"marker": f"v{version}"}},
                    namespaceId=runtime._data_namespace_id(),
                    deviceId=f"dev-{version}",
                    versions={"meridian:retirement": version},
                )
            )
        except Exception as exc:
            errors.append(exc)

    newer = threading.Thread(target=save, args=(3,))
    stale = threading.Thread(target=save, args=(2,))
    newer.start()
    assert version_three_entered.wait(timeout=2)
    stale.start()
    assert stale_blocked.wait(timeout=2)
    release_version_three.set()
    newer.join(timeout=3)
    stale.join(timeout=3)

    assert errors == []
    assert not newer.is_alive()
    assert not stale.is_alive()
    persisted = _read_json(path)
    assert persisted["marker"] == "v3"
    assert persisted["_meta"]["version"] == 3


def test_user_config_lock_timeout_fails_without_writing(tmp_path, monkeypatch):
    path = tmp_path / "retirement.json"
    path.write_text(json.dumps({"original": True}))
    monkeypatch.setattr(config_store, "_CONFIG_LOCK_TIMEOUT_SECONDS", 0.0)

    with config_store._config_write_lock(path, "active-owner"), pytest.raises(RuntimeError, match="lock"):
        config_store._write_locked_config_json(path, {"replacement": True}, "dev-a")

    assert _read_json(path) == {"original": True}


def test_live_config_lock_owner_is_never_evicted_by_file_age(tmp_path, monkeypatch):
    path = tmp_path / "retirement.json"
    path.write_text(json.dumps({"original": True}))
    owner_entered = threading.Event()
    release_owner = threading.Event()

    def hold_lock():
        with config_store._config_write_lock(path, "live-owner"):
            owner_entered.set()
            assert release_owner.wait(timeout=2)

    owner = threading.Thread(target=hold_lock)
    owner.start()
    assert owner_entered.wait(timeout=1)
    monkeypatch.setattr(config_store, "_CONFIG_LOCK_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(config_store, "_CONFIG_LOCK_POLL_SECONDS", 0.005)
    old = time.time() - 60
    os.utime(path.with_suffix(".lock"), (old, old))

    try:
        with pytest.raises(RuntimeError, match="lock"):
            config_store._write_locked_config_json(path, {"replacement": True}, "contender")
    finally:
        release_owner.set()
        owner.join(timeout=1)

    assert not owner.is_alive()
    assert _read_json(path) == {"original": True}


def test_legacy_blob_without_meta_reads_as_legacy_version_zero():
    assert config_store._config_blob_meta({"country": "br"}) == {
        "deviceId": "legacy",
        "writtenAt": None,
        "version": 0,
    }


def test_should_take_incoming_version_and_device_tiebreaks():
    assert config_store._should_take_incoming({"deviceId": "z", "version": 1}, {"deviceId": "a", "version": 2})
    assert config_store._should_take_incoming({"deviceId": "a", "version": 1}, {"deviceId": "b", "version": 1})
    assert not config_store._should_take_incoming({"deviceId": "b", "version": 1}, {"deviceId": "a", "version": 1})
    assert not config_store._should_take_incoming({"deviceId": "a", "version": 2}, {"deviceId": "z", "version": 1})


def test_budget_merge_preserves_distinct_months_from_two_devices(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    jan = {
        "baseCurrency": "EUR",
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {"1": {"transactions": [], "manualEntries": {"Rent": -1000}}},
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"1": "2026-05-10T10:00:00.000Z"}}}},
    }
    feb = {
        "baseCurrency": "EUR",
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {"2": {"transactions": [], "manualEntries": {"Salary": 5000}}},
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"2": "2026-05-10T10:00:01.000Z"}}}},
    }

    with TestClient(api.app) as client:
        identity = create_budget(client)["_budgetDataset"]
        first = save_budget(client, jan, identity, device_id="dev-a")
        second = save_budget(client, feb, identity, device_id="dev-b")
        loaded = client.get("/api/config/user-configs").json()["configs"][KEY]

    assert first.status_code == 200
    assert second.status_code == 200
    assert loaded["years"]["2026"]["months"]["1"]["manualEntries"]["Rent"] == -1000
    assert loaded["years"]["2026"]["months"]["2"]["manualEntries"]["Salary"] == 5000
    assert loaded["_meta"]["deviceId"] == "dev-b"


def test_budget_schema_merge_preserves_legacy_nodes_without_tombstones():
    year = {
        "type": "dynamic",
        "groups": [
            {
                "name": "Income",
                "type": "income",
                "categories": [{"name": "Work", "items": [{"name": "Salary"}]}],
            }
        ],
        "months": {},
    }

    groups, tombstones = budget_config._merge_budget_schema(year, year, "2026", 0, 0)

    assert tombstones == {}
    assert groups[0]["name"] == "Income"
    assert groups[0]["categories"][0]["items"][0]["name"] == "Salary"


def test_budget_schema_merge_orders_unicode_ids_with_the_cross_runtime_canonical_key():
    node_ids = ["ä", "é", "😀", "\ue000", "e\u0301", "z"]
    expected = ["ä", "é", "😀", "\ue000", "e\u0301", "z"]

    def group(node_id):
        return {
            "id": f"g-{node_id}",
            "name": f"Group {node_id}",
            "type": "expense",
            "order": 0,
            "updatedAt": "2000-01-01T00:00:00.000Z",
            "categories": [],
        }

    def category(node_id):
        return {
            "id": f"c-{node_id}",
            "name": f"Category {node_id}",
            "order": 0,
            "updatedAt": "2000-01-01T00:00:00.000Z",
            "items": [],
        }

    def item(node_id):
        return {
            "id": f"i-{node_id}",
            "name": f"Item {node_id}",
            "order": 0,
            "updatedAt": "2000-01-01T00:00:00.000Z",
        }

    def replica(ids):
        return {
            "type": "dynamic",
            "groups": [
                *(group(node_id) for node_id in ids),
                {
                    "id": "g-shared",
                    "name": "Shared",
                    "type": "expense",
                    "order": 1,
                    "updatedAt": "2000-01-01T00:00:00.000Z",
                    "categories": [
                        *(category(node_id) for node_id in ids),
                        {
                            "id": "c-shared",
                            "name": "Shared",
                            "order": 1,
                            "updatedAt": "2000-01-01T00:00:00.000Z",
                            "items": [item(node_id) for node_id in ids],
                        },
                    ],
                },
            ],
            "schemaTombstones": {},
            "months": {},
        }

    left = replica(node_ids[:3])
    right = replica(node_ids[3:])
    for current, incoming in ((left, right), (right, left)):
        groups, tombstones = budget_config._merge_budget_schema(current, incoming, "2026", 0, 0)
        assert tombstones == {}
        assert [node["id"] for node in groups[:6]] == [f"g-{node_id}" for node_id in expected]
        shared = next(node for node in groups if node["id"] == "g-shared")
        assert [node["id"] for node in shared["categories"][:6]] == [f"c-{node_id}" for node_id in expected]
        shared_category = next(node for node in shared["categories"] if node["id"] == "c-shared")
        assert [node["id"] for node in shared_category["items"]] == [f"i-{node_id}" for node_id in expected]


def test_budget_merge_reconciles_applied_hashes_after_clear():
    cleared = {
        "baseCurrency": "EUR",
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {
                    "1": {
                        "transactions": [],
                        "manualEntries": {},
                        "imports": [],
                        "importBatchTombstones": {"batch-a": "2026-05-29T10:00:00.000Z"},
                        "clearedAt": "2026-05-29T10:00:00.000Z",
                    }
                },
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"1": "2026-05-29T10:00:00.000Z"}}}},
    }
    stale = {
        "baseCurrency": "EUR",
        "imports": {"appliedHashes": ["hash-a:2026-01"]},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {
                    "1": {
                        "transactions": [
                            {
                                "id": "tx-a",
                                "importBatchId": "batch-a",
                                "created": "2026-05-29T09:59:00.000Z",
                            }
                        ],
                        "manualEntries": {},
                        "imports": [
                            {
                                "id": "batch-a",
                                "hash": "hash-a:2026-01",
                                "importedAt": "2026-05-29T09:59:00.000Z",
                                "txCount": 1,
                            }
                        ],
                    }
                },
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"1": "2026-05-29T09:59:00.000Z"}}}},
    }

    merged = budget_config._merge_budget_configs(cleared, stale)

    assert merged["years"]["2026"]["months"]["1"]["imports"] == []
    assert merged["imports"]["appliedHashes"] == []


def test_config_lock_serializes_cross_device_writes(tmp_path, monkeypatch):
    path = tmp_path / "networth.json"
    path.write_text(json.dumps({"initial": True}))
    original_atomic_write = config_store._atomic_write_json
    first_entered = threading.Event()
    release_first = threading.Event()
    errors = []

    def delayed_atomic_write(target, payload, *, mode=0o600):
        if payload.get("first"):
            first_entered.set()
            assert release_first.wait(timeout=2)
        original_atomic_write(target, payload, mode=mode)

    monkeypatch.setattr(config_store, "_atomic_write_json", delayed_atomic_write)
    second_blocked = _signal_lock_contention(monkeypatch)

    def write(payload, device):
        try:
            config_store._write_locked_config_json(path, payload, device)
        except Exception as exc:
            errors.append(exc)

    first = threading.Thread(target=write, args=({"first": True}, "dev-a"))
    second = threading.Thread(target=write, args=({"second": True}, "dev-b"))
    first.start()
    assert first_entered.wait(timeout=2)
    second.start()
    assert second_blocked.wait(timeout=2)
    assert second.is_alive()

    release_first.set()
    first.join(timeout=2)
    second.join(timeout=2)

    assert errors == []
    assert not first.is_alive()
    assert not second.is_alive()
    assert _read_json(path) == {"second": True}
    assert path.with_suffix(".lock").exists()


def test_unowned_legacy_lock_file_is_acquired_immediately(tmp_path):
    path = tmp_path / "retirement.json"
    lock = path.with_suffix(".lock")
    lock.write_text("dead-device")
    old = time.time() - 10
    os.utime(lock, (old, old))

    config_store._write_locked_config_json(path, {"fresh": True}, "dev-a")

    assert _read_json(path) == {"fresh": True}
    assert lock.exists()
    assert lock.stat().st_mode & 0o777 == 0o600


def test_advisory_config_lock_rejects_a_second_open_description(tmp_path, monkeypatch):
    path = tmp_path / "retirement.json"
    monkeypatch.setattr(config_store, "_CONFIG_LOCK_TIMEOUT_SECONDS", 0.0)

    with (
        config_store._config_write_lock(path, "dev-a"),
        pytest.raises(RuntimeError, match="lock"),
        config_store._config_write_lock(path, "dev-b"),
    ):
        raise AssertionError("second lock owner entered")


def test_concurrent_budget_posts_union_after_locked_reread(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    base = {
        "schemaVersion": 2,
        "baseCurrency": "EUR",
        "fxRates": {},
        "fxRatesByDate": {},
        "decimals": 0,
        "availableTags": [],
        "tagHealthWarnings": [],
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "years": {},
    }
    config_store._atomic_write_json(configs_dir / "budget.json", base)
    with TestClient(api.app) as client:
        identity = create_budget(client)["_budgetDataset"]
    first_inside_write = threading.Event()
    release_first = threading.Event()
    original_write = config_store._atomic_write_json

    def controlled_write(path, payload, *args, **kwargs):
        months = payload.get("years", {}).get("2026", {}).get("months", {})
        if "1" in months and "2" not in months:
            first_inside_write.set()
            assert release_first.wait(timeout=2)
        original_write(path, payload, *args, **kwargs)

    monkeypatch.setattr(config_store, "_atomic_write_json", controlled_write)
    second_blocked = _signal_lock_contention(monkeypatch)

    def payload(month, name, amount):
        return {
            **base,
            "years": {
                "2026": {
                    "type": "dynamic",
                    "groups": [],
                    "months": {
                        month: {
                            "transactions": [],
                            "manualEntries": {name: amount},
                            "manualEntryItemIds": {name: None},
                            "manualEntryMeta": {name: {"updatedAt": f"2026-08-08T10:00:0{month}.000Z"}},
                        }
                    },
                }
            },
            "_mergeMeta": {"years": {"2026": {"months": {month: f"2026-08-08T10:00:0{month}.000Z"}}}},
        }

    responses = []

    def post_budget(month, name, amount):
        with TestClient(api.app) as client:
            responses.append(
                save_budget(
                    client, payload(month, name, amount), identity, device_id="shared-device", version=int(month)
                )
            )

    first = threading.Thread(target=post_budget, args=("1", "Rent", -1000))
    second = threading.Thread(target=post_budget, args=("2", "Salary", 5000))
    first.start()
    assert first_inside_write.wait(timeout=2)
    second.start()
    assert second_blocked.wait(timeout=2)
    assert second.is_alive()
    release_first.set()
    first.join(timeout=3)
    second.join(timeout=3)

    assert [response.status_code for response in responses] == [200, 200]
    saved = _read_json(configs_dir / "budget-catalog-preview.json")
    assert saved["years"]["2026"]["months"]["1"]["manualEntries"] == {"Rent": -1000}
    assert saved["years"]["2026"]["months"]["2"]["manualEntries"] == {"Salary": 5000}


def test_corrupt_retired_config_is_preserved_and_cannot_be_quarantined(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    budget_path = configs_dir / "budget.json"
    damaged = b'{"years":'
    budget_path.write_bytes(damaged)
    incoming = {
        "schemaVersion": 2,
        "baseCurrency": "EUR",
        "fxRates": {},
        "fxRatesByDate": {},
        "decimals": 0,
        "availableTags": [],
        "tagHealthWarnings": [],
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "years": {},
    }

    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")
        blocked = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:budget": incoming}, "deviceId": "synthetic-device"},
        )
        assert budget_path.read_bytes() == damaged
        repaired = client.post(
            "/api/config/user-configs/repair",
            json={"key": "meridian:budget", "action": "reset"},
        )

    assert loaded.json()["configs"].get("meridian:budget") is None
    assert loaded.json()["budgetPreview"]["canCreate"] is False
    assert loaded.json()["errors"] == {}
    assert blocked.status_code == 200
    _assert_config_response(
        blocked,
        {
            "saved": [],
            "errors": {"meridian:budget": {"code": "budget_current_retired"}},
        },
    )
    assert repaired.status_code == 410
    assert budget_path.read_bytes() == damaged


def test_repair_refuses_healthy_budget_and_every_non_budget_key(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    healthy_budget = {
        "schemaVersion": 2,
        "baseCurrency": "EUR",
        "fxRates": {},
        "fxRatesByDate": {},
        "decimals": 0,
        "availableTags": [],
        "tagHealthWarnings": [],
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "years": {},
    }
    budget_path = configs_dir / "budget.json"
    budget_path.write_text(json.dumps(healthy_budget), encoding="utf-8")
    before = budget_path.read_bytes()

    with TestClient(api.app) as client:
        healthy_response = client.post(
            "/api/config/user-configs/repair",
            json={"key": "meridian:budget", "action": "reset"},
        )
        for key in sorted(user_configs._PERSISTED_KEYS - {"meridian:budget"}):
            response = client.post(
                "/api/config/user-configs/repair",
                json={"key": key, "action": "reset"},
            )
            assert response.status_code == 400
            assert response.json()["detail"] == "unsupported_config_key"

    assert healthy_response.status_code == 410
    assert healthy_response.json()["detail"]["code"] == "budget_current_retired"
    assert budget_path.read_bytes() == before


@pytest.mark.parametrize("target", ["year", "group"])
def test_budget_invalid_enum_is_bounded_and_recoverable(tmp_path, monkeypatch, target):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    budget_path = configs_dir / "budget.json"
    config = _budget_v2(groups=[{"id": "g", "name": "Income", "type": "income", "categories": []}])
    year = config["years"]["2026"]
    (year if target == "year" else year["groups"][0])["type"] = []
    invalid = json.dumps(config).encode()
    budget_path.write_bytes(invalid)
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(config)

    with TestClient(api.app) as client:
        fetched = client.get("/api/config/user-configs")
        assert fetched.status_code == 200
        assert "meridian:budget" not in fetched.json()["configs"]
        assert fetched.json()["budgetPreview"]["canCreate"] is False
        response = client.post(
            "/api/config/user-configs/repair",
            json={"key": "meridian:budget", "action": "reset"},
        )
    assert response.status_code == 410
    assert budget_path.read_bytes() == invalid


@pytest.mark.skipif(os.name == "nt", reason="POSIX quarantine durability ordering")
def test_retired_repair_never_reaches_replace_or_fsync(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    (configs_dir / "budget.json").write_text("{broken")
    events = []
    real_fsync = os.fsync
    real_replace = os.replace

    def tracked_fsync(fd):
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            events.append("directory-fsync")
        real_fsync(fd)

    def tracked_replace(source, destination):
        events.append("quarantine-replace")
        real_replace(source, destination)

    monkeypatch.setattr(os, "fsync", tracked_fsync)
    monkeypatch.setattr(os, "replace", tracked_replace)

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs/repair",
            json={"key": "meridian:budget", "action": "reset"},
        )

    assert response.status_code == 410
    assert events == []
    assert (configs_dir / "budget.json").read_text() == "{broken"


def _budget_v2(*, groups=None, months=None, base_currency="EUR"):
    clock = "2000-01-01T00:00:00.000Z"
    config = {
        "schemaVersion": 2,
        "baseCurrency": base_currency,
        "fxRates": {},
        "fxRatesByDate": {},
        "decimals": 0,
        "availableTags": [],
        "tagHealthWarnings": [],
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": groups or [],
                "months": months or {},
            }
        },
    }
    year = config["years"]["2026"]
    item_ids = {}
    for group in year["groups"]:
        group.setdefault("updatedAt", clock)
        for category in group.get("categories", []):
            category.setdefault("updatedAt", clock)
            for item in category.get("items", []):
                item.setdefault("updatedAt", clock)
                item_ids[item.get("name")] = item.get("id")
    for month_data in year["months"].values():
        manual_entries = month_data.setdefault("manualEntries", {})
        identities = month_data.setdefault("manualEntryItemIds", {})
        metadata = month_data.setdefault("manualEntryMeta", {})
        for label in manual_entries:
            identities.setdefault(label, item_ids.get(label))
            metadata.setdefault(label, {"updatedAt": clock})
        for tx in month_data.setdefault("transactions", []):
            tx.setdefault("tagItemId", item_ids.get(tx.get("tag")))
            tx.setdefault("updatedAt", clock)
        for batch in month_data.setdefault("imports", []):
            batch.setdefault("importedAt", clock)
    return config


def test_budget_backend_rejects_duplicate_ids_and_missing_dates():
    duplicate_groups = _budget_v2(
        groups=[
            {"id": "same", "name": "Income", "type": "income", "categories": []},
            {"id": "same", "name": "Expense", "type": "expense", "categories": []},
        ]
    )
    missing_date = _budget_v2(
        months={
            "1": {
                "transactions": [{"id": "tx-1", "date": "", "amount": -100, "currency": "EUR", "tag": None}],
                "manualEntries": {},
            }
        }
    )

    for invalid in (duplicate_groups, missing_date):
        try:
            budget_config._validate_budget_config_for_persistence(invalid)
        except budget_config.BudgetConfigValidationError:
            pass
        else:
            raise AssertionError("invalid Budget identity/date must fail validation")


def test_budget_backend_rejects_outer_whitespace_on_stable_ids_and_references():
    groups = [
        {
            "id": "group-income",
            "name": "Income",
            "type": "income",
            "categories": [
                {
                    "id": "category-work",
                    "name": "Work",
                    "items": [{"id": "item-salary", "name": "Salary"}],
                }
            ],
        }
    ]
    base = _budget_v2(
        groups=groups,
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx-1",
                        "date": "2026-01-01",
                        "amount": 1,
                        "currency": "EUR",
                        "tag": "Salary",
                    }
                ],
                "manualEntries": {},
                "imports": [{"id": "batch-1", "hash": "hash"}],
            }
        },
    )
    mutators = (
        lambda cfg: cfg["years"]["2026"].update(
            {"incarnationId": " incarnation ", "incarnationCreatedAt": "2000-01-01T00:00:00.000Z"}
        ),
        lambda cfg: cfg["years"]["2026"]["groups"][0].update({"id": " group-income "}),
        lambda cfg: cfg["years"]["2026"]["groups"][0]["categories"][0].update({"id": " category-work "}),
        lambda cfg: cfg["years"]["2026"]["groups"][0]["categories"][0]["items"][0].update({"id": " item-salary "}),
        lambda cfg: cfg["years"]["2026"]["months"]["1"]["transactions"][0].update({"id": " tx-1 "}),
        lambda cfg: cfg["years"]["2026"]["months"]["1"]["transactions"][0].update({"tagItemId": " item-salary "}),
        lambda cfg: cfg["years"]["2026"]["months"]["1"]["imports"][0].update({"id": " batch-1 "}),
        lambda cfg: cfg["years"]["2026"]["months"]["1"]["transactions"][0].update({"importBatchId": " batch-1 "}),
    )

    for mutate in mutators:
        invalid = json.loads(json.dumps(base))
        mutate(invalid)
        with pytest.raises(budget_config.BudgetConfigValidationError):
            budget_config._validate_budget_config_for_persistence(invalid)


def test_budget_backend_rejects_live_labels_bound_to_conflicting_item_ids():
    groups = [
        {
            "id": "group-income",
            "name": "Income",
            "type": "income",
            "categories": [
                {
                    "id": "category-work",
                    "name": "Work",
                    "items": [{"id": "item-salary", "name": "Salary"}],
                }
            ],
        }
    ]
    invalid_transaction = _budget_v2(
        groups=groups,
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx-1",
                        "date": "2026-01-01",
                        "amount": 100,
                        "currency": "EUR",
                        "tag": "Salary",
                        "tagItemId": "missing-item",
                    }
                ],
                "manualEntries": {},
            }
        },
    )
    invalid_manual = _budget_v2(
        groups=groups,
        months={
            "1": {
                "transactions": [],
                "manualEntries": {"Salary": 100},
                "manualEntryItemIds": {"Salary": "missing-item"},
            }
        },
    )
    invalid_static = _budget_v2(groups=groups)
    invalid_static["years"]["2026"] = {
        "type": "static",
        "groups": groups,
        "values": {"Salary": [100, *([0] * 11)]},
        "valueItemIds": {"Salary": "missing-item"},
    }

    for invalid in (invalid_transaction, invalid_manual, invalid_static):
        with pytest.raises(budget_config.BudgetConfigValidationError, match="conflicting stable identity"):
            budget_config._validate_budget_config_for_persistence(invalid)


def test_budget_backend_rejects_incomplete_exact_v2_references_and_record_clocks():
    groups = [
        {
            "id": "group-income",
            "name": "Income",
            "type": "income",
            "categories": [
                {
                    "id": "category-work",
                    "name": "Work",
                    "items": [{"id": "item-salary", "name": "Salary"}],
                }
            ],
        }
    ]
    base = _budget_v2(
        groups=groups,
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx-1",
                        "date": "2026-01-01",
                        "amount": 100,
                        "currency": "EUR",
                        "tag": "Salary",
                    }
                ],
                "manualEntries": {"Salary": 100},
            }
        },
    )

    invalid_payloads = []
    missing_reference = config_store._json_clone(base)
    del missing_reference["years"]["2026"]["months"]["1"]["transactions"][0]["tagItemId"]
    invalid_payloads.append(missing_reference)
    missing_manual_reference = config_store._json_clone(base)
    del missing_manual_reference["years"]["2026"]["months"]["1"]["manualEntryItemIds"]["Salary"]
    invalid_payloads.append(missing_manual_reference)
    missing_schema_clock = config_store._json_clone(base)
    del missing_schema_clock["years"]["2026"]["groups"][0]["updatedAt"]
    invalid_payloads.append(missing_schema_clock)
    missing_transaction_clock = config_store._json_clone(base)
    del missing_transaction_clock["years"]["2026"]["months"]["1"]["transactions"][0]["updatedAt"]
    invalid_payloads.append(missing_transaction_clock)
    missing_manual_clock = config_store._json_clone(base)
    del missing_manual_clock["years"]["2026"]["months"]["1"]["manualEntryMeta"]["Salary"]
    invalid_payloads.append(missing_manual_clock)

    static_base = _budget_v2()
    static_base["years"]["2026"] = {
        "type": "static",
        "groups": base["years"]["2026"]["groups"],
        "schemaTombstones": {},
        "values": {"Salary": [100, *([0] * 11)]},
        "valueItemIds": {"Salary": "item-salary"},
        "staticValueMeta": {"Salary": ["2026-08-09T10:00:00.000Z", *([None] * 11)]},
    }
    missing_static_reference = config_store._json_clone(static_base)
    del missing_static_reference["years"]["2026"]["valueItemIds"]["Salary"]
    invalid_payloads.append(missing_static_reference)
    missing_static_clock = config_store._json_clone(static_base)
    missing_static_clock["years"]["2026"]["staticValueMeta"]["Salary"][0] = None
    invalid_payloads.append(missing_static_clock)

    missing_import_clock = config_store._json_clone(base)
    missing_import_clock["years"]["2026"]["months"]["1"]["imports"] = [{"id": "batch-1", "hash": "synthetic:2026-01"}]
    invalid_payloads.append(missing_import_clock)

    ambiguous_manual_clock = config_store._json_clone(base)
    ambiguous_manual_clock["years"]["2026"]["months"]["1"]["manualEntryMeta"]["Salary"] = {
        "updatedAt": "2026-08-09T10:00:00.000Z",
        "deletedAt": "2026-08-09T10:00:01.000Z",
    }
    invalid_payloads.append(ambiguous_manual_clock)

    future_observed_fx = config_store._json_clone(base)
    future_observed_fx["fxRatesByDate"] = {
        "USD/EUR": {
            "2026-01-04": {
                "rate": 0.92,
                "date": "2026-07-01",
                "fetchedAt": "2026-08-09T10:00:00.000Z",
                "provisional": False,
            }
        }
    }
    invalid_payloads.append(future_observed_fx)

    for invalid in invalid_payloads:
        with pytest.raises(budget_config.BudgetConfigValidationError):
            budget_config._validate_budget_config_for_persistence(invalid)


def test_budget_backend_accepts_dated_fx_observed_on_or_before_the_requested_date():
    config = _budget_v2()
    config["fxRatesByDate"] = {
        "USD/EUR": {
            "2026-01-04": {
                "rate": 0.92,
                "date": "2026-01-02",
                "fetchedAt": "2026-08-09T10:00:00.000Z",
                "provisional": False,
            },
            "2026-01-05": {
                "rate": 0.93,
                "date": "2026-01-05",
                "fetchedAt": "2026-08-09T10:00:00.000Z",
                "provisional": False,
            },
        }
    }

    budget_config._validate_budget_config_for_persistence(config)


def test_budget_backend_rejects_explicit_false_provisional_state_before_the_request_date():
    contradictory = _budget_v2()
    contradictory["fxRatesByDate"] = {
        "USD/EUR": {
            "2026-01-10": {
                "rate": 0.92,
                "date": "2026-01-07",
                "fetchedAt": "2026-01-09T10:00:00.000Z",
                "provisional": False,
            }
        }
    }
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_config_for_persistence(contradictory)

    additive_legacy = config_store._json_clone(contradictory)
    del additive_legacy["fxRatesByDate"]["USD/EUR"]["2026-01-10"]["provisional"]
    budget_config._validate_budget_config_for_persistence(additive_legacy)

    unsupported_finality = config_store._json_clone(contradictory)
    del unsupported_finality["fxRatesByDate"]["USD/EUR"]["2026-01-10"]["fetchedAt"]
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_config_for_persistence(unsupported_finality)

    flagless_without_acquisition = config_store._json_clone(unsupported_finality)
    del flagless_without_acquisition["fxRatesByDate"]["USD/EUR"]["2026-01-10"]["provisional"]
    budget_config._validate_budget_config_for_persistence(flagless_without_acquisition)

    same_day_without_acquisition = config_store._json_clone(unsupported_finality)
    same_day_without_acquisition["fxRatesByDate"]["USD/EUR"]["2026-01-10"]["date"] = "2026-01-10"
    budget_config._validate_budget_config_for_persistence(same_day_without_acquisition)

    mature_earlier_close = config_store._json_clone(contradictory)
    mature_earlier_close["fxRatesByDate"]["USD/EUR"]["2026-01-10"]["fetchedAt"] = "2026-01-10T10:00:00.000Z"
    budget_config._validate_budget_config_for_persistence(mature_earlier_close)

    provenance_free_finality = _budget_v2()
    provenance_free_finality["fxRatesByDate"] = {"USD/EUR": {"2026-01-10": {"rate": 0.92, "provisional": False}}}
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_config_for_persistence(provenance_free_finality)

    additive_rate_only = config_store._json_clone(provenance_free_finality)
    del additive_rate_only["fxRatesByDate"]["USD/EUR"]["2026-01-10"]["provisional"]
    budget_config._validate_budget_config_for_persistence(additive_rate_only)

    acquisition_only = config_store._json_clone(provenance_free_finality)
    acquisition_only["fxRatesByDate"]["USD/EUR"]["2026-01-10"]["fetchedAt"] = "2026-01-10T10:00:00.000Z"
    budget_config._validate_budget_config_for_persistence(acquisition_only)


def test_budget_backend_recreated_year_clock_retires_only_older_tombstones():
    deleted_at = "2026-08-09T10:00:01.000Z"
    recreated_at = "2026-08-09T10:00:01.001Z"
    recreated = _budget_v2()
    recreated["_mergeMeta"] = {
        "topLevel": {},
        "years": {"2026": {"__year": recreated_at, "months": {}}},
    }
    deleted = _budget_v2()
    deleted["years"] = {}
    deleted["yearTombstones"] = {"2026": deleted_at}
    deleted["_mergeMeta"] = {
        "topLevel": {},
        "years": {"2026": {"__year": "2026-08-09T09:00:00.000Z", "months": {}}},
    }

    for merged in (
        budget_config._merge_budget_configs(recreated, deleted),
        budget_config._merge_budget_configs(deleted, recreated),
    ):
        assert merged["years"]["2026"]["type"] == "dynamic"
        assert "2026" not in merged["yearTombstones"]

    equal_or_later_deletions = (recreated_at, "2026-08-09T10:00:01.002Z")
    for tombstone in equal_or_later_deletions:
        later_deleted = config_store._json_clone(deleted)
        later_deleted["yearTombstones"]["2026"] = tombstone
        for merged in (
            budget_config._merge_budget_configs(recreated, later_deleted),
            budget_config._merge_budget_configs(later_deleted, recreated),
        ):
            assert "2026" not in merged["years"]
            assert merged["yearTombstones"]["2026"] == tombstone


def test_budget_backend_recreated_year_incarnation_fences_stale_live_records():
    recreated = _budget_v2(
        groups=[
            {
                "id": "group-new",
                "name": "New plan",
                "type": "expense",
                "categories": [],
                "updatedAt": "2026-08-09T10:00:00.000Z",
            }
        ]
    )
    recreated["years"]["2026"].update(
        {
            "incarnationId": "incarnation-new",
            "incarnationCreatedAt": "2026-08-09T10:00:00.000Z",
        }
    )
    recreated["_mergeMeta"] = {
        "topLevel": {},
        "years": {"2026": {"__year": "2026-08-09T10:00:00.000Z", "months": {}}},
    }
    stale = _budget_v2(
        groups=[
            {
                "id": "group-deleted",
                "name": "Deleted plan",
                "type": "expense",
                "categories": [],
                "updatedAt": "2026-08-09T10:05:00.000Z",
            }
        ],
        months={
            "2": {
                "transactions": [
                    {
                        "id": "tx-deleted",
                        "date": "2026-02-01",
                        "amount": -500,
                        "currency": "EUR",
                        "tag": None,
                        "tagItemId": None,
                        "updatedAt": "2026-08-09T10:05:00.000Z",
                    }
                ],
                "manualEntries": {},
            }
        },
    )
    stale["_mergeMeta"] = {
        "topLevel": {},
        "years": {"2026": {"__year": "2026-08-09T10:05:00.000Z", "months": {}}},
    }

    for merged in (
        budget_config._merge_budget_configs(recreated, stale),
        budget_config._merge_budget_configs(stale, recreated),
    ):
        assert merged["years"]["2026"]["incarnationId"] == "incarnation-new"
        assert [group["id"] for group in merged["years"]["2026"]["groups"]] == ["group-new"]
        assert "2" not in merged["years"]["2026"]["months"]
        assert merged["_mergeMeta"]["years"]["2026"]["__year"] == "2026-08-09T10:00:00.000Z"
        budget_config._validate_budget_config_for_persistence(merged)

    orphaned_meta = _budget_v2()
    orphaned_meta["years"] = {}
    orphaned_meta["_mergeMeta"] = {
        "topLevel": {},
        "years": {"2026": {"__year": "2026-08-09T10:10:00.000Z", "months": {"12": "2026-08-09T10:10:00.000Z"}}},
    }
    for merged in (
        budget_config._merge_budget_configs(recreated, orphaned_meta),
        budget_config._merge_budget_configs(orphaned_meta, recreated),
    ):
        assert merged["years"]["2026"]["incarnationId"] == "incarnation-new"
        assert merged["_mergeMeta"]["years"]["2026"] == {
            "__year": "2026-08-09T10:00:00.000Z",
            "months": {},
        }


def test_budget_backend_year_incarnation_metadata_is_additive_but_atomic():
    legacy = _budget_v2()
    budget_config._validate_budget_config_for_persistence(legacy)

    complete = _budget_v2()
    complete["years"]["2026"].update(
        {
            "incarnationId": "incarnation-2026",
            "incarnationCreatedAt": "2026-08-09T10:00:00.000Z",
        }
    )
    budget_config._validate_budget_config_for_persistence(complete)

    missing_clock = config_store._json_clone(complete)
    del missing_clock["years"]["2026"]["incarnationCreatedAt"]
    with pytest.raises(budget_config.BudgetConfigValidationError, match="incarnation metadata is incomplete"):
        budget_config._validate_budget_config_for_persistence(missing_clock)

    missing_id = config_store._json_clone(complete)
    del missing_id["years"]["2026"]["incarnationId"]
    with pytest.raises(budget_config.BudgetConfigValidationError, match="incarnation metadata is incomplete"):
        budget_config._validate_budget_config_for_persistence(missing_id)


def test_budget_backend_cross_type_merge_preserves_the_winning_financial_container():
    clock = "2000-01-01T00:00:00.000Z"
    groups = [
        {
            "id": "group-income",
            "name": "Income",
            "type": "income",
            "categories": [
                {
                    "id": "category-work",
                    "name": "Work",
                    "items": [{"id": "item-salary", "name": "Salary"}],
                }
            ],
        }
    ]

    def dynamic_replica(schema_clock):
        config = _budget_v2(
            groups=config_store._json_clone(groups),
            months={
                "1": {
                    "transactions": [
                        {
                            "id": "tx-salary",
                            "date": "2026-01-01",
                            "amount": 100,
                            "currency": "EUR",
                            "tag": "Salary",
                        }
                    ],
                    "manualEntries": {},
                }
            },
        )
        config["_mergeMeta"] = {
            "topLevel": {},
            "years": {"2026": {"__year": schema_clock, "months": {}}},
        }
        budget_config._validate_budget_config_for_persistence(config)
        return config

    def static_replica(schema_clock):
        config = _budget_v2(groups=config_store._json_clone(groups))
        config["years"]["2026"] = {
            "type": "static",
            "groups": config["years"]["2026"]["groups"],
            "schemaTombstones": {},
            "values": {"Salary": [100, *([0] * 11)]},
            "valueItemIds": {"Salary": "item-salary"},
            "staticValueMeta": {"Salary": [clock, *([None] * 11)]},
        }
        config["_mergeMeta"] = {
            "topLevel": {},
            "years": {"2026": {"__year": schema_clock, "months": {}}},
        }
        budget_config._validate_budget_config_for_persistence(config)
        return config

    older_static = static_replica("2000-01-01T00:00:01.000Z")
    newer_dynamic = dynamic_replica("2000-01-01T00:00:02.000Z")
    newer_static = static_replica("2000-01-01T00:00:03.000Z")

    for merged in (
        budget_config._merge_budget_configs(older_static, newer_dynamic),
        budget_config._merge_budget_configs(newer_dynamic, older_static),
    ):
        assert merged["years"]["2026"]["type"] == "dynamic"
        assert merged["years"]["2026"]["months"]["1"]["transactions"][0]["id"] == "tx-salary"
        assert "values" not in merged["years"]["2026"]
        budget_config._validate_budget_config_for_persistence(merged)

    for merged in (
        budget_config._merge_budget_configs(newer_static, newer_dynamic),
        budget_config._merge_budget_configs(newer_dynamic, newer_static),
    ):
        assert merged["years"]["2026"]["type"] == "static"
        assert merged["years"]["2026"]["values"]["Salary"][0] == 100
        assert "months" not in merged["years"]["2026"]
        budget_config._validate_budget_config_for_persistence(merged)

    equal_static = static_replica("2000-01-01T00:00:04.000Z")
    equal_dynamic = dynamic_replica("2000-01-01T00:00:04.000Z")
    forward = budget_config._merge_budget_configs(equal_static, equal_dynamic)
    reverse = budget_config._merge_budget_configs(equal_dynamic, equal_static)
    assert forward["years"]["2026"] == reverse["years"]["2026"]
    for merged in (forward, reverse):
        budget_config._validate_budget_config_for_persistence(merged)


def test_budget_backend_orders_exclusive_manual_lifecycle_events_in_both_directions():
    groups = [
        {
            "id": "group-income",
            "name": "Income",
            "type": "income",
            "categories": [
                {
                    "id": "category-work",
                    "name": "Work",
                    "items": [{"id": "item-plan", "name": "Plan"}],
                }
            ],
        }
    ]

    def replica(amount, metadata):
        config = _budget_v2(groups=groups, months={"1": {"transactions": [], "manualEntries": {}}})
        month = config["years"]["2026"]["months"]["1"]
        month["manualEntryItemIds"]["Plan"] = "item-plan"
        month["manualEntryMeta"]["Plan"] = metadata
        if amount is not None:
            month["manualEntries"]["Plan"] = amount
        budget_config._validate_budget_config_for_persistence(config)
        return config

    update = replica(100, {"updatedAt": "2026-08-09T10:00:02.000Z"})
    earlier_delete = replica(None, {"deletedAt": "2026-08-09T10:00:01.000Z"})
    equal_delete = replica(None, {"deletedAt": "2026-08-09T10:00:02.000Z"})
    later_delete = replica(None, {"deletedAt": "2026-08-09T10:00:03.000Z"})

    for merged in (
        budget_config._merge_budget_configs(update, earlier_delete),
        budget_config._merge_budget_configs(earlier_delete, update),
    ):
        assert merged["years"]["2026"]["months"]["1"]["manualEntries"]["Plan"] == 100
    for merged in (
        budget_config._merge_budget_configs(update, equal_delete),
        budget_config._merge_budget_configs(equal_delete, update),
        budget_config._merge_budget_configs(update, later_delete),
        budget_config._merge_budget_configs(later_delete, update),
    ):
        assert "Plan" not in merged["years"]["2026"]["months"]["1"]["manualEntries"]


def test_budget_backend_same_clock_manual_writes_converge_in_both_directions():
    groups = [
        {
            "id": "group-expense",
            "name": "Expenses",
            "type": "expense",
            "categories": [
                {
                    "id": "category-home",
                    "name": "Home",
                    "items": [{"id": "item-rent", "name": "Rent"}],
                }
            ],
        }
    ]
    clock = "2000-01-01T00:00:00.000Z"

    def replica(amount):
        config = _budget_v2(
            groups=config_store._json_clone(groups),
            months={"1": {"transactions": [], "manualEntries": {"Rent": amount}}},
        )
        config["years"]["2026"]["months"]["1"]["manualEntryMeta"]["Rent"] = {"updatedAt": clock}
        return config

    left = replica(-111)
    right = replica(-222)
    forward = budget_config._merge_budget_configs(left, right)
    reverse = budget_config._merge_budget_configs(right, left)

    assert forward["years"]["2026"]["months"]["1"] == reverse["years"]["2026"]["months"]["1"]
    budget_config._validate_budget_config_for_persistence(forward)
    budget_config._validate_budget_config_for_persistence(reverse)


@pytest.mark.parametrize("reverse", [False, True])
def test_budget_fractional_deletions_do_not_resurrect_stale_transactions(tmp_path, monkeypatch, reverse):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    clocks = ["2026-01-06T10:00:00.000100Z", "2026-01-06T10:00:00.000900Z"]
    if reverse:
        clocks.reverse()
    replicas = [
        _budget_v2(
            months={
                "1": {
                    "transactions": [],
                    "manualEntries": {},
                    "imports": [],
                    "transactionTombstones": {"tx": clock},
                    "importBatchTombstones": {"batch": clock},
                }
            }
        )
        for clock in clocks
    ]
    stale = _budget_v2(
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx",
                        "date": "2026-01-06",
                        "amount": 10,
                        "currency": "EUR",
                        "tag": "",
                        "created": "2026-01-06T09:00:00.000Z",
                        "updatedAt": "2026-01-06T10:00:00.000500Z",
                    }
                ]
            }
        }
    )
    with TestClient(api.app) as client:
        identity = create_budget(client)["_budgetDataset"]
        for replica in [*replicas, stale]:
            budget_config._validate_budget_config_for_persistence(replica)
            response = save_budget(client, replica, identity)
            assert response.status_code == 200
            assert response.json()["saved"] == [KEY]
        final = client.get("/api/config/user-configs").json()["configs"][KEY]
    month = final["years"]["2026"]["months"]["1"]
    assert month["transactions"] == []
    assert month["transactionTombstones"]["tx"] == "2026-01-06T10:00:00.000900Z"
    assert month["importBatchTombstones"]["batch"] == "2026-01-06T10:00:00.000900Z"


def test_budget_backend_orders_valid_sub_millisecond_static_clocks():
    groups = [
        {
            "id": "group-expense",
            "name": "Expenses",
            "type": "expense",
            "updatedAt": "2026-01-01T00:00:00.000Z",
            "categories": [
                {
                    "id": "category-home",
                    "name": "Home",
                    "updatedAt": "2026-01-01T00:00:00.000Z",
                    "items": [
                        {
                            "id": "item-rent",
                            "name": "Rent",
                            "updatedAt": "2026-01-01T00:00:00.000Z",
                        }
                    ],
                }
            ],
        }
    ]

    def replica(amount, updated_at):
        config = _budget_v2(groups=config_store._json_clone(groups))
        config["years"]["2026"] = {
            "type": "static",
            "groups": config_store._json_clone(groups),
            "schemaTombstones": {},
            "values": {"Rent": [amount, *([0] * 11)]},
            "valueItemIds": {"Rent": "item-rent"},
            "staticValueMeta": {"Rent": [updated_at, *(["2026-01-01T00:00:00.000Z"] * 11)]},
        }
        budget_config._validate_budget_config_for_persistence(config)
        return config

    older = replica(-9, "2026-01-01T00:00:00.123400Z")
    newer = replica(-1, "2026-01-01T00:00:00.123499Z")
    for merged in (
        budget_config._merge_budget_configs(older, newer),
        budget_config._merge_budget_configs(newer, older),
    ):
        assert merged["years"]["2026"]["values"]["Rent"][0] == -1


def test_budget_backend_month_clear_reifies_manual_deletions_in_both_directions():
    groups = [
        {
            "id": "group-expense",
            "name": "Expenses",
            "type": "expense",
            "categories": [
                {
                    "id": "category-home",
                    "name": "Home",
                    "items": [{"id": "item-rent", "name": "Rent"}],
                }
            ],
        }
    ]
    updated_at = "2000-01-01T00:00:00.000Z"
    cleared_at = "2000-01-01T00:00:01.000Z"
    live = _budget_v2(
        groups=config_store._json_clone(groups),
        months={"1": {"transactions": [], "manualEntries": {"Rent": -100}}},
    )
    live_month = live["years"]["2026"]["months"]["1"]
    live_month["manualEntryMeta"]["Rent"] = {"updatedAt": updated_at}
    cleared = config_store._json_clone(live)
    cleared_month = cleared["years"]["2026"]["months"]["1"]
    cleared_month["manualEntries"] = {}
    cleared_month["manualEntryItemIds"] = {}
    cleared_month["clearedAt"] = cleared_at

    for merged in (
        budget_config._merge_budget_configs(cleared, live),
        budget_config._merge_budget_configs(live, cleared),
    ):
        month = merged["years"]["2026"]["months"]["1"]
        assert month["manualEntries"] == {}
        assert month["manualEntryItemIds"] == {"Rent": "item-rent"}
        assert month["manualEntryMeta"] == {"Rent": {"deletedAt": cleared_at}}
        budget_config._validate_budget_config_for_persistence(merged)


def _budget_move_state(february, march):
    transaction = {"amount": -42.5, "currency": "EUR", "tag": None, "created": "2000-01-01T00:00:00.000Z"}
    config = _budget_v2(months={"2": february, "3": march})
    for month, data in config["years"]["2026"]["months"].items():
        for tx in data["transactions"]:
            tx.update({**transaction, "date": f"2026-0{month}-10"})
            if tx["id"] == "moved" and month == "3":
                tx["movedFromPeriod"] = "2026-02"
    return config


def _budget_move_merges(left, right):
    merge = budget_config._merge_budget_configs
    for merged in (merge(left, right), merge(right, left)):
        for result in (merged, merge(merged, left), merge(right, merged), merge(merged, merged)):
            budget_config._validate_budget_config_for_persistence(result)
            yield result["years"]["2026"]["months"]


@pytest.mark.parametrize(("moved_at", "cleared_at"), [(2, 3), (3, 2)])
def test_budget_backend_keeps_a_move_until_a_month_clear_that_saw_it(moved_at, cleared_at):
    clock = "2000-01-0{}T00:00:00.000Z".format

    def mover(edited_at):
        return _budget_move_state(
            {"transactionTombstones": {"moved": clock(moved_at)}},
            {"transactions": [{"id": "own"}, {"id": "moved", "updatedAt": clock(edited_at)}]},
        )

    unaware = _budget_move_state({"transactions": [{"id": "moved"}]}, {"clearedAt": clock(cleared_at)})
    for months in _budget_move_merges(mover(moved_at), unaware):
        assert months["2"]["transactions"] == []
        assert [(tx["id"], tx["amount"]) for tx in months["3"]["transactions"]] == [("moved", -42.5)]

    aware = _budget_move_state(months["2"], {**months["3"], "transactions": [], "clearedAt": clock(4)})
    for months in _budget_move_merges(aware, mover(5)):
        assert months["2"]["transactions"] == months["3"]["transactions"] == []


def test_budget_backend_keeps_an_imported_return_after_a_month_clear_when_a_stale_edit_wins():
    clock = "2000-01-0{}T00:00:00.000Z".format
    returned = _budget_move_state(
        {
            "transactions": [
                {
                    "id": "moved",
                    "updatedAt": clock(3),
                    "importBatchId": None,
                    "sourceImportBatchId": "batch",
                    "movedFromPeriod": "2026-03",
                }
            ],
            "importBatchTombstones": {"batch": clock(2)},
            "clearedAt": clock(2),
        },
        {"transactionTombstones": {"moved": clock(3)}},
    )
    stale = _budget_move_state(
        {
            "transactions": [{"id": "moved", "updatedAt": clock(4), "importBatchId": "batch"}],
            "imports": [{"id": "batch", "importedAt": clock(1)}],
        },
        {},
    )

    for months in _budget_move_merges(returned, stale):
        assert [(tx["id"], tx["updatedAt"]) for tx in months["2"]["transactions"]] == [("moved", clock(4))]


def test_budget_backend_judges_a_month_clear_by_the_newest_move_when_a_stale_edit_wins():
    clock = "2000-01-0{}T00:00:00.000Z".format
    source = {"transactionTombstones": {"moved": clock(1)}}
    round_trip = _budget_move_state(source, {"transactions": [{"id": "moved", "updatedAt": clock(3)}]})
    months = round_trip["years"]["2026"]["months"]
    months["3"]["transactions"][0]["movedFromPeriod"] = "2026-04"
    months["4"] = {**config_store._json_clone(months["2"]), "transactionTombstones": {"moved": clock(3)}}
    stale = _budget_move_state(source, {"transactions": [{"id": "moved", "updatedAt": clock(4)}]})
    cleared = _budget_move_state(source, {"clearedAt": clock(5)})
    merge = budget_config._merge_budget_configs

    for edited in (merge(round_trip, stale), merge(stale, round_trip)):
        for months in _budget_move_merges(edited, cleared):
            assert [(tx["id"], tx["updatedAt"]) for tx in months["3"]["transactions"]] == [("moved", clock(4))]


def test_budget_backend_keeps_the_move_evidence_when_a_stale_source_edit_loses():
    clock = "2000-01-0{}T00:00:00.000Z".format
    mover = _budget_move_state(
        {"transactionTombstones": {"moved": clock(2)}},
        {"transactions": [{"id": "moved", "updatedAt": clock(4)}]},
    )
    stale = _budget_move_state({"transactions": [{"id": "moved", "updatedAt": clock(3)}]}, {})

    for months in _budget_move_merges(mover, stale):
        assert months["2"]["transactions"] == []
        assert months["2"]["transactionTombstones"] == {"moved": clock(2)}
        assert [tx["id"] for tx in months["3"]["transactions"]] == ["moved"]


def test_budget_backend_preserves_legacy_reference_and_clock_inference():
    legacy = _budget_v2(
        groups=[
            {
                "id": "group-income",
                "name": "Income",
                "type": "income",
                "categories": [
                    {
                        "id": "category-work",
                        "name": "Work",
                        "items": [{"id": "item-salary", "name": "Salary"}],
                    }
                ],
            }
        ],
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx-1",
                        "date": "2026-01-01",
                        "amount": 100,
                        "currency": "EUR",
                        "tag": "Salary",
                    }
                ],
                "manualEntries": {"Salary": 100},
            }
        },
    )
    legacy["schemaVersion"] = 1
    year = legacy["years"]["2026"]
    del year["groups"][0]["updatedAt"]
    del year["groups"][0]["categories"][0]["updatedAt"]
    del year["groups"][0]["categories"][0]["items"][0]["updatedAt"]
    month = year["months"]["1"]
    del month["transactions"][0]["tagItemId"]
    del month["transactions"][0]["updatedAt"]
    del month["manualEntryItemIds"]
    del month["manualEntryMeta"]

    normalized = budget_config._normalize_budget_config(legacy)
    budget_config._validate_budget_config_for_persistence(normalized)

    assert normalized["schemaVersion"] == 2
    assert month is not normalized["years"]["2026"]["months"]["1"]
    assert normalized["years"]["2026"]["months"]["1"]["transactions"][0]["tagItemId"] == "item-salary"


def test_budget_exact_v2_is_validated_before_identity_reconciliation(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    config = _budget_v2(
        groups=[
            {
                "id": "group-income",
                "name": "Income",
                "type": "income",
                "categories": [
                    {
                        "id": "category-work",
                        "name": "Work",
                        "items": [{"id": "item-salary", "name": "Salary"}],
                    }
                ],
            }
        ],
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx-conflict",
                        "date": "2026-01-01",
                        "amount": 100,
                        "currency": "EUR",
                        "tag": "Salary",
                        "tagItemId": "missing-item",
                    }
                ],
                "manualEntries": {},
            }
        },
    )

    missing_reference = config_store._json_clone(config)
    del missing_reference["years"]["2026"]["months"]["1"]["transactions"][0]["tagItemId"]
    with TestClient(api.app) as client:
        identity = create_budget(client)["_budgetDataset"]
        results = [save_budget(client, payload, identity) for payload in (config, missing_reference)]

    for result in results:
        assert result.status_code == 422
        assert result.json()["detail"]["code"] == "budget_config_invalid"
    assert not (tmp_path / "configs" / "budget.json").exists()


def test_budget_unknown_version_and_malformed_merge_metadata_fail_per_key(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    malformed = _budget_v2()
    malformed["_mergeMeta"] = "not-an-object"
    (configs_dir / "budget.json").write_text(json.dumps(malformed))
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(malformed)

    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")
        unknown = _budget_v2()
        unknown["schemaVersion"] = 999
        with pytest.raises(budget_config.BudgetConfigValidationError):
            budget_config._prepare_budget_config_for_persistence(unknown)
        saved = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:budget": unknown}, "deviceId": "synthetic-device"},
        )

    _assert_config_response(
        loaded,
        {
            "configs": {},
            "errors": {},
        },
    )
    _assert_config_response(
        saved,
        {
            "saved": [],
            "errors": {"meridian:budget": {"code": "budget_current_retired"}},
        },
    )


def test_config_batch_acknowledges_valid_keys_when_budget_is_invalid(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    invalid_budget = _budget_v2()
    invalid_budget["schemaVersion"] = 999

    with TestClient(api.app) as client:
        result = client.post(
            "/api/config/user-configs",
            json={
                "configs": {
                    "meridian:budget": invalid_budget,
                    "meridian:realestate": {"country": "de"},
                },
                "deviceId": "synthetic-device",
            },
        )
        loaded = client.get("/api/config/user-configs")

    _assert_config_response(
        result,
        {
            "saved": ["meridian:realestate"],
            "errors": {"meridian:budget": {"code": "budget_current_retired"}},
        },
    )
    assert loaded.json()["configs"]["meridian:realestate"]["country"] == "de"
    assert "meridian:budget" not in loaded.json()["configs"]


def test_budget_backend_upgrades_legacy_missing_ids_before_validation():
    legacy = {
        "baseCurrency": "EUR",
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [
                    {
                        "name": "Income",
                        "type": "income",
                        "categories": [{"name": "Work", "items": [{"name": "Salary"}]}],
                    }
                ],
                "months": {
                    "1": {
                        "transactions": [
                            {
                                "date": "2026-01-01",
                                "amount": 100,
                                "currency": "EUR",
                                "tag": "Salary",
                            }
                        ],
                        "manualEntries": {},
                        "imports": [{"hash": "legacy:2026-01"}],
                    }
                },
            }
        },
    }

    normalized = budget_config._normalize_budget_config(legacy)
    budget_config._validate_budget_config_for_persistence(normalized)

    year = normalized["years"]["2026"]
    assert year["groups"][0]["id"].startswith("legacy-group-")
    assert year["months"]["1"]["transactions"][0]["id"].startswith("legacy-transaction-")
    assert year["months"]["1"]["imports"][0]["id"].startswith("legacy-import-batch-")


def test_budget_backend_restores_pre_v2_ui_shapes_without_quarantine(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    legacy = {
        "baseCurrency": "EUR",
        "decimals": 0,
        "availableTags": [],
        "fxRates": {},
        "fxRatesByDate": {},
        "imports": {"appliedHashes": []},
        "importRules": [],
        "tagHealthWarnings": [],
        "yearTombstones": {},
        "years": {
            "2025": {
                "type": "static",
                "groups": [
                    {
                        "name": "Expenses",
                        "type": "expense",
                        "categories": [{"name": "Home", "items": [{"name": "Rent"}]}],
                    }
                ],
                "values": {"Rent": [100, *([0] * 11)]},
            },
            "2026": {
                "type": "dynamic",
                "groups": [
                    {
                        "name": "",
                        "type": "expense",
                        "categories": [{"name": "", "items": []}],
                    }
                ],
                "months": {
                    "1": {
                        "transactions": [
                            {
                                "date": "2026-02-03",
                                "amount": -25,
                                "currency": "EUR",
                                "tag": None,
                                "payee": "Synthetic legacy row",
                            }
                        ],
                        "manualEntries": {},
                    }
                },
            },
        },
    }
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    (configs_dir / "budget.json").write_text(json.dumps(legacy), encoding="utf-8")

    with TestClient(api.app) as client:
        response = client.get("/api/config/user-configs")

    assert response.json()["errors"] == {}
    assert "meridian:budget" not in response.json()["configs"]
    assert response.json()["budgetPreview"]["canCreate"] is False
    restored = budget_config._prepare_budget_config_for_persistence(legacy, allow_legacy_repair=True)
    assert restored["schemaVersion"] == 1
    assert restored["years"]["2025"]["values"]["Rent"][0] == -100
    assert restored["years"]["2026"]["months"]["1"]["transactions"] == []
    assert len(restored["years"]["2026"]["months"]["2"]["transactions"]) == 1

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:budget": legacy}},
        )

    assert response.json()["saved"] == []
    assert response.json()["errors"]["meridian:budget"]["code"] == "budget_current_retired"
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(legacy)

    repaired = json.loads(json.dumps(restored))
    repaired["schemaVersion"] = 2
    repaired["years"]["2026"]["groups"][0]["name"] = "Recovered expenses"
    repaired["years"]["2026"]["groups"][0]["categories"][0]["name"] = "Recovered category"
    persisted = budget_config._prepare_budget_config_for_persistence(repaired)
    assert json.loads((configs_dir / "budget.json").read_text(encoding="utf-8")) == legacy
    assert persisted["schemaVersion"] == 2
    assert persisted["years"]["2025"]["values"]["Rent"][0] == -100
    assert len(persisted["years"]["2026"]["months"]["2"]["transactions"]) == 1


def test_budget_locked_merge_keeps_one_cross_runtime_legacy_transaction(tmp_path):
    legacy = {
        "baseCurrency": "EUR",
        "decimals": 0,
        "availableTags": [],
        "tagHealthWarnings": [],
        "fxRates": {},
        "fxRatesByDate": {},
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [
                    {
                        "name": "Income",
                        "type": "income",
                        "categories": [{"name": "Work", "items": [{"name": "Salary"}]}],
                    }
                ],
                "months": {
                    "1": {
                        "transactions": [
                            {
                                "date": "2026-01-01",
                                "amount": 1234.56,
                                "currency": "EUR",
                                "tag": "Salary",
                                "payee": "Synthetic",
                            }
                        ],
                        "manualEntries": {},
                        "imports": [],
                    }
                },
            }
        },
    }
    browser_v2 = budget_config._normalize_budget_config(legacy)
    expected_id = next(
        vector["expectedId"] for vector in _BUDGET_LEGACY_ID_VECTORS if vector["name"] == "transaction-decimal"
    )
    assert browser_v2["years"]["2026"]["months"]["1"]["transactions"][0]["id"] == expected_id

    exact_v2 = config_store._json_clone(browser_v2)
    exact_v2["years"]["2026"]["months"]["1"]["transactions"][0]["id"] = "persisted-exact-id"
    assert (
        budget_config._prepare_budget_config_for_persistence(exact_v2)["years"]["2026"]["months"]["1"]["transactions"][
            0
        ]["id"]
        == "persisted-exact-id"
    )

    current_meta = {
        "deviceId": "synthetic-current",
        "writtenAt": "2000-01-01T00:00:00.000Z",
        "version": 1,
    }
    incoming_meta = {
        "deviceId": "synthetic-incoming",
        "writtenAt": "2000-01-01T00:00:01.000Z",
        "version": 2,
    }
    for index, (existing, incoming) in enumerate(((legacy, browser_v2), (browser_v2, legacy))):
        filepath = tmp_path / f"budget-{index}.json"
        config_store._atomic_write_json(filepath, config_store._with_config_meta(existing, current_meta))

        user_configs._commit_user_config(
            filepath,
            "meridian:budget",
            incoming,
            incoming_meta,
        )

        stored = budget_config._prepare_budget_config_for_persistence(_read_json(filepath))
        transactions = config_store._strip_config_meta(stored)["years"]["2026"]["months"]["1"]["transactions"]
        assert [transaction["id"] for transaction in transactions] == [expected_id]
        assert sum(transaction["amount"] for transaction in transactions) == pytest.approx(1234.56)


def test_budget_backend_backfills_stable_record_clocks_from_container_metadata():
    legacy = _budget_v2(
        groups=[
            {
                "id": "group-income",
                "name": "Income",
                "type": "income",
                "categories": [
                    {
                        "id": "category-work",
                        "name": "Work",
                        "items": [{"id": "item-salary", "name": "Salary"}],
                    }
                ],
            }
        ],
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx-1",
                        "date": "2026-01-01",
                        "amount": 100,
                        "currency": "EUR",
                        "tag": "Salary",
                    }
                ],
                "manualEntries": {"Salary": 10},
            }
        },
    )
    legacy["schemaVersion"] = 1
    year = legacy["years"]["2026"]
    del year["groups"][0]["updatedAt"]
    del year["groups"][0]["categories"][0]["updatedAt"]
    del year["groups"][0]["categories"][0]["items"][0]["updatedAt"]
    del year["months"]["1"]["transactions"][0]["updatedAt"]
    del year["months"]["1"]["manualEntryMeta"]
    legacy["_mergeMeta"] = {
        "years": {
            "2026": {
                "__year": "2026-08-09T10:00:00.000Z",
                "months": {"1": "2026-08-09T10:01:00.000Z"},
            }
        }
    }

    normalized = budget_config._normalize_budget_config(legacy)
    year = normalized["years"]["2026"]

    assert year["groups"][0]["updatedAt"] == "2026-08-09T10:00:00.000Z"
    assert year["groups"][0]["categories"][0]["updatedAt"] == "2026-08-09T10:00:00.000Z"
    assert year["groups"][0]["categories"][0]["items"][0]["updatedAt"] == "2026-08-09T10:00:00.000Z"
    assert year["months"]["1"]["transactions"][0]["updatedAt"] == "2026-08-09T10:01:00.000Z"
    assert year["months"]["1"]["manualEntryMeta"]["Salary"]["updatedAt"] == ("2026-08-09T10:01:00.000Z")
    assert budget_config._normalize_budget_config(normalized) == normalized


def test_budget_backend_year_tombstones_scan_newer_contained_record_clocks():
    live = _budget_v2(
        groups=[
            {
                "id": "group-income",
                "name": "Income",
                "type": "income",
                "updatedAt": "2026-08-09T10:05:00.000Z",
                "categories": [],
            }
        ],
        months={},
    )
    live["_mergeMeta"] = {
        "topLevel": {},
        "years": {"2026": {"__year": "2026-08-01T00:00:00.000Z", "months": {}}},
    }
    deleted = _budget_v2()
    deleted["years"] = {}
    deleted["yearTombstones"] = {"2026": "2026-08-09T10:00:00.000Z"}
    deleted["_mergeMeta"] = {"topLevel": {}, "years": {}}

    for merged in (
        budget_config._merge_budget_configs(live, deleted),
        budget_config._merge_budget_configs(deleted, live),
    ):
        assert "2026" in merged["years"]
        assert "2026" not in merged["yearTombstones"]


def test_budget_backend_year_tombstones_scan_every_semantic_record_family():
    newer = "2026-08-09T10:05:00.000Z"
    deleted = _budget_v2()
    deleted["years"] = {}
    deleted["yearTombstones"] = {"2026": "2026-08-09T10:00:00.000Z"}
    deleted["_mergeMeta"] = {"topLevel": {}, "years": {}}

    def dynamic(patch):
        return {"type": "dynamic", "groups": [], "schemaTombstones": {}, "months": {}, **patch}

    def month(patch):
        return {
            "transactions": [],
            "manualEntries": {},
            "manualEntryItemIds": {},
            "manualEntryMeta": {},
            "imports": [],
            "importBatchTombstones": {},
            "transactionTombstones": {},
            **patch,
        }

    live_years = [
        dynamic({"schemaTombstones": {"item-old": newer}}),
        {
            "type": "static",
            "groups": [],
            "schemaTombstones": {},
            "values": {"Plan": [1, *([0] * 11)]},
            "valueItemIds": {"Plan": None},
            "staticValueMeta": {"Plan": [newer, *([None] * 11)]},
        },
        dynamic({"months": {"1": month({"clearedAt": newer})}}),
        dynamic(
            {
                "months": {
                    "1": month(
                        {
                            "transactions": [
                                {
                                    "id": "tx-newer",
                                    "date": "2026-01-01",
                                    "amount": 1,
                                    "currency": "EUR",
                                    "tag": None,
                                    "tagItemId": None,
                                    "updatedAt": newer,
                                }
                            ]
                        }
                    )
                }
            }
        ),
        dynamic(
            {
                "months": {
                    "1": month(
                        {
                            "manualEntryMeta": {"Plan": {"deletedAt": newer}},
                            "importBatchTombstones": {"batch-old": newer},
                            "transactionTombstones": {"tx-old": newer},
                        }
                    )
                }
            }
        ),
        dynamic(
            {
                "months": {
                    "1": month({"imports": [{"id": "batch-newer", "hash": "synthetic:2026-01", "importedAt": newer}]})
                }
            }
        ),
    ]

    for year_data in live_years:
        live = _budget_v2()
        live["years"]["2026"] = year_data
        live["_mergeMeta"] = {
            "topLevel": {},
            "years": {"2026": {"__year": "2026-08-01T00:00:00.000Z", "months": {}}},
        }
        for merged in (
            budget_config._merge_budget_configs(live, deleted),
            budget_config._merge_budget_configs(deleted, live),
        ):
            assert "2026" in merged["years"]
            assert "2026" not in merged["yearTombstones"]


def test_budget_backend_normalizes_legacy_string_warning_periods():
    legacy = _budget_v2()
    legacy["tagHealthWarnings"] = [
        {
            "id": "legacy-warning",
            "code": "dividend-tag-migration-manual-mismatch",
            "year": "2026",
            "month": "1",
            "message": "Synthetic legacy warning",
        }
    ]

    normalized = budget_config._normalize_budget_config(legacy)

    assert normalized["tagHealthWarnings"][0]["year"] == 2026
    assert normalized["tagHealthWarnings"][0]["month"] == 1
    budget_config._validate_budget_config_for_persistence(normalized)


@pytest.mark.parametrize(
    ("timestamp", "accepted"),
    [
        ("2026-01-01T00:00:00Z", True),
        ("2026-01-01T00:00:00.123456+05:30", True),
        ("Jan 1 2026", False),
        ("2026-01-01", False),
        ("2026-02-30T00:00:00Z", False),
        ("2026-01-01T24:00:00Z", False),
        ("2026-01-01T00:00:00", False),
    ],
)
def test_budget_backend_uses_strict_iso_timestamp_contract(timestamp, accepted):
    assert budget_config._budget_valid_timestamp(timestamp) is accepted


def test_budget_backend_bounds_future_clock_authority():
    now = datetime(2026, 8, 9, 0, 0, tzinfo=timezone.utc)

    assert budget_config._budget_valid_timestamp("2026-08-09T00:05:00.000Z", now=now)
    assert budget_config._budget_valid_timestamp("2026-08-09T00:05:00.000000Z", now=now)
    assert not budget_config._budget_valid_timestamp("2026-08-09T00:05:00.000001Z", now=now)
    assert not budget_config._budget_valid_timestamp("2026-08-09T00:05:00.001Z", now=now)
    assert not budget_config._budget_valid_timestamp("9999-01-01T00:00:00.000Z", now=now)

    base = _budget_v2(
        groups=[
            {
                "id": "group-home",
                "name": "Home",
                "type": "expense",
                "categories": [
                    {
                        "id": "category-home",
                        "name": "Housing",
                        "items": [
                            {
                                "id": "item-rent",
                                "name": "Rent",
                            }
                        ],
                    }
                ],
            }
        ],
        months={
            "1": {
                "transactions": [
                    {
                        "id": "tx-rent",
                        "date": "2026-01-01",
                        "amount": -1000,
                        "currency": "EUR",
                        "tag": "Rent",
                    }
                ],
                "manualEntries": {"Rent": -1000},
                "imports": [{"id": "batch-1", "hash": "synthetic:2026-01"}],
            }
        },
    )
    poisoned_configs = []

    poisoned = config_store._json_clone(base)
    poisoned["years"]["2026"]["groups"][0]["categories"][0]["items"][0]["updatedAt"] = "9999-01-01T00:00:00.000Z"
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["years"]["2026"]["months"]["1"]["manualEntryMeta"]["Rent"]["updatedAt"] = "9999-01-01T00:00:00.000Z"
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["years"]["2026"]["months"]["1"]["transactions"][0]["updatedAt"] = "9999-01-01T00:00:00.000Z"
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["years"]["2026"]["months"]["1"]["imports"][0]["importedAt"] = "9999-01-01T00:00:00.000Z"
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["years"]["2026"]["schemaTombstones"] = {"retired-item": "9999-01-01T00:00:00.000Z"}
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["years"]["2026"]["months"]["1"]["transactionTombstones"] = {
        "retired-transaction": "9999-01-01T00:00:00.000Z"
    }
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["yearTombstones"] = {"2025": "9999-01-01T00:00:00.000Z"}
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["fxRatesByDate"] = {
        "BRL/EUR": {
            "2026-08-01": {
                "rate": 0.165,
                "date": "2026-08-01",
                "fetchedAt": "2026-08-09T00:05:00.000Z",
                "updatedAt": "9999-01-01T00:00:00.000Z",
            }
        }
    }
    poisoned_configs.append(poisoned)

    poisoned = config_store._json_clone(base)
    poisoned["_mergeMeta"] = {
        "topLevel": {"decimals": "9999-01-01T00:00:00.000Z"},
        "years": {},
    }
    poisoned_configs.append(poisoned)

    for poisoned in poisoned_configs:
        with pytest.raises(budget_config.BudgetConfigValidationError):
            budget_config._validate_budget_config_for_persistence(poisoned)

    bounded_dated_fx = config_store._json_clone(base)
    bounded_dated_fx["fxRatesByDate"] = {
        "BRL/EUR": {
            "2026-08-01": {
                "rate": 0.165,
                "date": "2026-08-01",
                "fetchedAt": "2026-08-09T00:05:00.000Z",
                "updatedAt": "2026-08-09T00:05:00.000Z",
            }
        }
    }
    budget_config._validate_budget_config_for_persistence(bounded_dated_fx)


def test_budget_backend_composes_rename_with_earlier_financial_edits_in_both_orders():
    def dynamic(item_name, schema_clock, amount, amount_clock):
        return _budget_v2(
            groups=[
                {
                    "id": "group-home",
                    "name": "Home",
                    "type": "expense",
                    "updatedAt": schema_clock,
                    "categories": [
                        {
                            "id": "category-home",
                            "name": "Housing",
                            "updatedAt": schema_clock,
                            "items": [
                                {
                                    "id": "item-rent",
                                    "name": item_name,
                                    "updatedAt": schema_clock,
                                }
                            ],
                        }
                    ],
                }
            ],
            months={
                "1": {
                    "transactions": [
                        {
                            "id": "tx-rent",
                            "date": "2026-01-01",
                            "amount": amount,
                            "currency": "EUR",
                            "tag": item_name,
                            "tagItemId": "item-rent",
                            "note": "newer amount decision" if amount == -1200 else "stale snapshot",
                            "updatedAt": amount_clock,
                        }
                    ],
                    "manualEntries": {item_name: amount},
                    "manualEntryItemIds": {item_name: "item-rent"},
                    "manualEntryMeta": {item_name: {"updatedAt": amount_clock}},
                }
            },
        )

    renamed = dynamic(
        "Housing",
        "2026-08-08T10:00:02.000Z",
        -1000,
        "2026-08-08T10:00:00.000Z",
    )
    edited = dynamic(
        "Rent",
        "2026-08-08T10:00:00.000Z",
        -1200,
        "2026-08-08T10:00:01.000Z",
    )

    for merged in (
        budget_config._merge_budget_configs(renamed, edited),
        budget_config._merge_budget_configs(edited, renamed),
    ):
        year = merged["years"]["2026"]
        assert year["groups"][0]["categories"][0]["items"][0]["name"] == "Housing"
        assert year["months"]["1"]["manualEntries"] == {"Housing": -1200}
        assert year["months"]["1"]["transactions"][0] == {
            **year["months"]["1"]["transactions"][0],
            "amount": -1200,
            "tag": "Housing",
            "tagItemId": "item-rent",
            "note": "newer amount decision",
        }

    def static(item_name, schema_clock, amount, amount_clock):
        cfg = _budget_v2(
            groups=[
                {
                    "id": "group-home",
                    "name": "Home",
                    "type": "expense",
                    "updatedAt": schema_clock,
                    "categories": [
                        {
                            "id": "category-home",
                            "name": "Housing",
                            "updatedAt": schema_clock,
                            "items": [
                                {
                                    "id": "item-rent",
                                    "name": item_name,
                                    "updatedAt": schema_clock,
                                }
                            ],
                        }
                    ],
                }
            ]
        )
        cfg["years"]["2026"] = {
            "type": "static",
            "groups": cfg["years"]["2026"]["groups"],
            "values": {item_name: [amount, *([0] * 11)]},
            "valueItemIds": {item_name: "item-rent"},
            "staticValueMeta": {item_name: [amount_clock, *([None] * 11)]},
            "schemaTombstones": {},
        }
        return cfg

    renamed_static = static(
        "Housing",
        "2026-08-08T10:00:02.000Z",
        -1000,
        "2026-08-08T10:00:00.000Z",
    )
    edited_static = static(
        "Rent",
        "2026-08-08T10:00:00.000Z",
        -1200,
        "2026-08-08T10:00:01.000Z",
    )
    for merged in (
        budget_config._merge_budget_configs(renamed_static, edited_static),
        budget_config._merge_budget_configs(edited_static, renamed_static),
    ):
        year = merged["years"]["2026"]
        assert year["groups"][0]["categories"][0]["items"][0]["name"] == "Housing"
        assert year["values"]["Housing"][0] == -1200
        assert year["staticValueMeta"]["Housing"][0] == "2026-08-08T10:00:01.000Z"


def test_budget_backend_static_identity_merge_prefers_the_live_replica_in_both_orders():
    def replica(item_id, item_clock, amount, amount_clock, tombstones=None):
        config = _budget_v2(
            groups=[
                {
                    "id": "group-home",
                    "name": "Home",
                    "type": "expense",
                    "updatedAt": item_clock,
                    "categories": [
                        {
                            "id": "category-home",
                            "name": "Housing",
                            "updatedAt": item_clock,
                            "items": [{"id": item_id, "name": "Rent", "updatedAt": item_clock}],
                        }
                    ],
                }
            ]
        )
        config["years"]["2026"] = {
            "type": "static",
            "groups": config["years"]["2026"]["groups"],
            "schemaTombstones": tombstones or {},
            "values": {"Rent": [amount, *([0] * 11)]},
            "valueItemIds": {"Rent": item_id},
            "staticValueMeta": {"Rent": [amount_clock, *([None] * 11)]},
        }
        return config

    current = replica(
        "item-new",
        "2026-08-08T10:00:03.000Z",
        -100,
        "2026-08-08T10:00:04.000Z",
        {"item-old": "2026-08-08T10:00:02.000Z"},
    )
    stale = replica(
        "item-old",
        "2026-08-08T10:00:00.000Z",
        -50,
        "2026-08-08T10:00:01.000Z",
    )
    budget_config._validate_budget_config_for_persistence(current)
    budget_config._validate_budget_config_for_persistence(stale)

    forward = budget_config._merge_budget_configs(current, stale)
    reverse = budget_config._merge_budget_configs(stale, current)
    for merged in (forward, reverse):
        budget_config._validate_budget_config_for_persistence(merged)
        year = merged["years"]["2026"]
        assert year["values"]["Rent"][0] == -100
        assert year["valueItemIds"]["Rent"] == "item-new"
    assert forward == reverse


def test_budget_backend_static_reclassification_and_stale_cell_edit_remain_valid():
    def replica(group_type, amounts, group_clock, amount_clock):
        config = _budget_v2(
            groups=[
                {
                    "id": "group-plan",
                    "name": "Plan",
                    "type": group_type,
                    "updatedAt": group_clock,
                    "categories": [
                        {
                            "id": "category-plan",
                            "name": "Plan",
                            "updatedAt": "2026-08-30T10:00:00.000Z",
                            "items": [
                                {
                                    "id": "item-plan",
                                    "name": "Plan",
                                    "updatedAt": "2026-08-30T10:00:00.000Z",
                                }
                            ],
                        }
                    ],
                }
            ]
        )
        config["years"]["2026"] = {
            "type": "static",
            "groups": config["years"]["2026"]["groups"],
            "schemaTombstones": {},
            "values": {"Plan": amounts},
            "valueItemIds": {"Plan": "item-plan"},
            "staticValueMeta": {"Plan": [amount_clock if month < 3 else None for month in range(12)]},
        }
        return config

    for live_type, live_sign, stale_type, stale_sign in (
        ("income", 1, "expense", -1),
        ("expense", -1, "income", 1),
    ):
        reclassified = replica(
            live_type,
            [100 * live_sign, 0, 50 * live_sign, *([0] * 9)],
            "2026-08-30T10:02:00.000Z",
            "2026-08-30T10:02:00.000Z",
        )
        stale_cell_edit = replica(
            stale_type,
            [125 * stale_sign, 0, 75 * stale_sign, *([0] * 9)],
            "2026-08-30T10:00:00.000Z",
            "2026-08-30T10:03:00.000Z",
        )
        budget_config._validate_budget_config_for_persistence(reclassified)
        budget_config._validate_budget_config_for_persistence(stale_cell_edit)

        forward = budget_config._merge_budget_configs(reclassified, stale_cell_edit)
        reverse = budget_config._merge_budget_configs(stale_cell_edit, reclassified)
        for merged in (forward, reverse):
            budget_config._validate_budget_config_for_persistence(merged)
            assert merged["years"]["2026"]["groups"][0]["type"] == live_type
            assert merged["years"]["2026"]["values"]["Plan"][:3] == [
                125 * live_sign,
                0,
                75 * live_sign,
            ]
        assert forward == reverse

        observed_edit = replica(
            live_type,
            [140 * live_sign, 0, 80 * live_sign, *([0] * 9)],
            "2026-08-30T10:02:00.000Z",
            "2026-08-30T10:04:00.000Z",
        )
        assert budget_config._merge_budget_configs(reclassified, observed_edit)["years"]["2026"]["values"]["Plan"][
            :3
        ] == [
            140 * live_sign,
            0,
            80 * live_sign,
        ]


def test_budget_backend_tag_generation_delete_suppresses_a_stale_assignment():
    def replica(available_tags, available_tag_ids, vocabulary_clock, tags, tag_refs, node_clock):
        config = _budget_v2(
            groups=[
                {
                    "id": "group-expense",
                    "name": "Expense",
                    "type": "expense",
                    "tags": tags,
                    "tagRefs": tag_refs,
                    "tagsUpdatedAt": node_clock,
                    "updatedAt": node_clock,
                    "categories": [],
                }
            ]
        )
        config["availableTags"] = available_tags
        config["availableTagIds"] = available_tag_ids
        config["_mergeMeta"] = {
            "topLevel": {"availableTags": vocabulary_clock},
            "years": {},
        }
        return config

    removed = replica([], {}, "2026-08-30T10:02:00.000Z", [], {}, "2026-08-30T10:02:00.000Z")
    stale_assignment = replica(
        ["Essential"],
        {"Essential": "tag-essential-v1"},
        "2026-08-30T10:00:00.000Z",
        ["Essential"],
        {"Essential": "tag-essential-v1"},
        "2026-08-30T10:03:00.000Z",
    )

    forward = budget_config._merge_budget_configs(removed, stale_assignment)
    reverse = budget_config._merge_budget_configs(stale_assignment, removed)
    for merged in (forward, reverse):
        assert merged["availableTags"] == []
        assert merged["availableTagIds"] == {}
        assert merged["years"]["2026"]["groups"][0]["tags"] == []
        assert merged["years"]["2026"]["groups"][0]["tagRefs"] == {}
    assert forward == reverse


def test_budget_backend_additively_migrates_structure_tag_generation_references():
    config = _budget_v2(
        groups=[
            {
                "id": "group-expense",
                "name": "Expense",
                "type": "expense",
                "tags": ["Essential"],
                "updatedAt": "2026-08-30T10:00:00.000Z",
                "categories": [],
            }
        ]
    )
    config["availableTags"] = ["Essential"]
    budget_config._validate_budget_config_for_persistence(config)

    migrated = budget_config._prepare_budget_config_for_persistence(config)
    tag_id = budget_config._budget_legacy_id("structure-tag", "Essential")
    assert migrated["availableTagIds"] == {"Essential": tag_id}
    assert migrated["years"]["2026"]["groups"][0]["tagRefs"] == {"Essential": tag_id}
    budget_config._validate_budget_config_for_persistence(migrated)
    assert budget_config._prepare_budget_config_for_persistence(migrated) == migrated

    invalid = json.loads(json.dumps(migrated))
    invalid["years"]["2026"]["groups"][0]["tagRefs"]["Essential"] = "superseded-generation"
    with pytest.raises(budget_config.BudgetConfigValidationError, match="group tag references"):
        budget_config._validate_budget_config_for_persistence(invalid)

    partial = json.loads(json.dumps(migrated))
    del partial["availableTagIds"]
    with pytest.raises(budget_config.BudgetConfigValidationError, match="group tag references"):
        budget_config._validate_budget_config_for_persistence(partial)

    hidden = _budget_v2(
        groups=[
            {
                "id": "group-expense",
                "name": "Expense",
                "type": "expense",
                "tags": ["Retired"],
                "updatedAt": "2026-08-30T10:00:00.000Z",
                "categories": [],
            }
        ]
    )
    hidden_migrated = budget_config._prepare_budget_config_for_persistence(hidden)
    assert hidden_migrated["years"]["2026"]["groups"][0]["tagRefs"] == {
        "Retired": budget_config._budget_legacy_id("structure-tag-orphan", "Retired")
    }
    budget_config._validate_budget_config_for_persistence(hidden_migrated)

    readded = json.loads(json.dumps(hidden_migrated))
    readded["availableTags"] = ["Retired"]
    readded["availableTagIds"] = {"Retired": "tag-retired-v2"}
    reconciled = budget_config._reconcile_budget_structure_tag_identities(readded)
    assert reconciled["years"]["2026"]["groups"][0]["tags"] == []
    assert reconciled["years"]["2026"]["groups"][0]["tagRefs"] == {}


def test_budget_backend_does_not_resurrect_timestamp_absent_records_from_container_clocks():
    deleted = _budget_v2(
        groups=[],
        months={
            "1": {
                "transactions": [],
                "transactionTombstones": {"shared": "2026-08-09T10:00:01.000Z"},
                "manualEntries": {},
                "manualEntryMeta": {"Rent": {"deletedAt": "2026-08-09T10:00:01.000Z"}},
            }
        },
    )
    deleted["_mergeMeta"] = {"years": {"2026": {"months": {"1": "2026-08-09T10:00:01.000Z"}}}}
    stale = _budget_v2(
        groups=[],
        months={
            "1": {
                "transactions": [
                    {
                        "id": "shared",
                        "date": "2026-01-01",
                        "amount": -10,
                        "currency": "EUR",
                        "tag": None,
                    }
                ],
                "manualEntries": {"Rent": -10, "Other": -1},
            }
        },
    )
    stale["_mergeMeta"] = {"years": {"2026": {"months": {"1": "2026-08-09T10:00:02.000Z"}}}}

    for merged in (
        budget_config._merge_budget_configs(deleted, stale),
        budget_config._merge_budget_configs(stale, deleted),
    ):
        month = merged["years"]["2026"]["months"]["1"]
        assert month["transactions"] == []
        assert "Rent" not in month["manualEntries"]
        assert month["manualEntries"]["Other"] == -1


def test_budget_backend_rejects_static_values_with_wrong_group_signs():
    expense = _budget_v2(groups=[])
    expense["years"]["2026"] = {
        "type": "static",
        "groups": [
            {
                "id": "group-expense",
                "name": "Expenses",
                "type": "expense",
                "updatedAt": "2000-01-01T00:00:00.000Z",
                "categories": [
                    {
                        "id": "category-home",
                        "name": "Home",
                        "updatedAt": "2000-01-01T00:00:00.000Z",
                        "items": [
                            {
                                "id": "item-rent",
                                "name": "Rent",
                                "updatedAt": "2000-01-01T00:00:00.000Z",
                            }
                        ],
                    }
                ],
            }
        ],
        "values": {"Rent": [100, *([0] * 11)]},
        "valueItemIds": {"Rent": "item-rent"},
        "staticValueMeta": {"Rent": ["2000-01-01T00:00:00.000Z", *([None] * 11)]},
    }
    income = config_store._json_clone(expense)
    income["years"]["2026"]["groups"][0]["type"] = "income"
    income["years"]["2026"]["values"]["Rent"][0] = -100
    zero = config_store._json_clone(expense)
    zero["years"]["2026"]["values"]["Rent"] = [0] * 12

    for invalid in (expense, income):
        with pytest.raises(budget_config.BudgetConfigValidationError, match="sign"):
            budget_config._validate_budget_config_for_persistence(invalid)
    budget_config._validate_budget_config_for_persistence(zero)


def test_budget_backend_reconciles_conflicting_moves_to_one_destination():
    source_tombstone = {
        "transactions": [],
        "manualEntries": {},
        "transactionTombstones": {"shared": "2026-08-08T10:00:02.000Z"},
    }

    def moved(month, tx_date, updated_at):
        return _budget_v2(
            months={
                "1": source_tombstone,
                month: {
                    "transactions": [
                        {
                            "id": "shared",
                            "date": tx_date,
                            "amount": -10,
                            "currency": "EUR",
                            "tag": None,
                            "movedFromPeriod": "2026-01",
                            "updatedAt": updated_at,
                        }
                    ],
                    "manualEntries": {},
                },
            }
        )

    merged = budget_config._merge_budget_configs(
        moved("2", "2026-02-01", "2026-08-08T10:00:01.000Z"),
        moved("3", "2026-03-01", "2026-08-08T10:00:02.000Z"),
    )
    reverse = budget_config._merge_budget_configs(
        moved("3", "2026-03-01", "2026-08-08T10:00:02.000Z"),
        moved("2", "2026-02-01", "2026-08-08T10:00:01.000Z"),
    )

    for result in (merged, reverse):
        live = [
            (month, tx)
            for month, month_data in result["years"]["2026"]["months"].items()
            for tx in month_data.get("transactions", [])
            if tx.get("id") == "shared"
        ]
        assert [(month, tx["date"]) for month, tx in live] == [("3", "2026-03-01")]


def test_budget_backend_orders_transaction_tombstones_against_writes():
    live = _budget_v2(
        months={
            "1": {
                "transactions": [
                    {
                        "id": "shared",
                        "date": "2026-01-05",
                        "amount": -12,
                        "currency": "EUR",
                        "tag": None,
                        "updatedAt": "2026-08-08T10:00:03.000Z",
                    }
                ],
                "manualEntries": {},
            }
        }
    )
    live["_mergeMeta"] = {"years": {"2026": {"months": {"1": "2026-08-08T10:00:03.000Z"}}}}
    deleted = _budget_v2(
        months={
            "1": {
                "transactions": [],
                "manualEntries": {},
                "transactionTombstones": {"shared": "2026-08-08T10:00:02.000Z"},
            }
        }
    )
    deleted["_mergeMeta"] = {"years": {"2026": {"months": {"1": "2026-08-08T10:00:02.000Z"}}}}

    for merged in (
        budget_config._merge_budget_configs(live, deleted),
        budget_config._merge_budget_configs(deleted, live),
    ):
        month = merged["years"]["2026"]["months"]["1"]
        assert [transaction["id"] for transaction in month["transactions"]] == ["shared"]
        assert month["transactionTombstones"] == {}

    deleted["years"]["2026"]["months"]["1"]["transactionTombstones"]["shared"] = "2026-08-08T10:00:04.000Z"
    assert budget_config._merge_budget_configs(live, deleted)["years"]["2026"]["months"]["1"]["transactions"] == []


def test_budget_backend_rejects_noncanonical_dates_and_render_unsafe_fields():
    invalid_configs = []

    basic_date = _budget_v2(
        months={
            "1": {
                "transactions": [{"id": "tx-1", "date": "20260101", "amount": -1, "currency": "EUR", "tag": None}],
                "manualEntries": {},
            }
        }
    )
    invalid_configs.append(basic_date)

    basic_fx_date = _budget_v2()
    basic_fx_date["fxRatesByDate"] = {"USD/EUR": {"20260101": {"rate": 0.9, "date": "2026-01-01"}}}
    invalid_configs.append(basic_fx_date)

    unsafe_warning = _budget_v2()
    unsafe_warning["tagHealthWarnings"] = [{"id": "warning-1", "code": "synthetic", "message": {"unsafe": True}}]
    invalid_configs.append(unsafe_warning)

    unsafe_batch = _budget_v2(
        months={
            "1": {
                "transactions": [],
                "manualEntries": {},
                "imports": [{"id": "batch-1", "hash": "synthetic:2026-01", "fileName": {}}],
            }
        }
    )
    invalid_configs.append(unsafe_batch)

    for invalid in invalid_configs:
        with pytest.raises(budget_config.BudgetConfigValidationError):
            budget_config._validate_budget_config_for_persistence(invalid)


def test_budget_config_api_preserves_saved_data_on_base_currency_conflict(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    eur = _budget_v2(months={"1": {"transactions": [], "manualEntries": {"Salary": 100}}})
    usd = _budget_v2(base_currency="USD")

    with TestClient(api.app) as client:
        identity = create_budget(client)["_budgetDataset"]
        saved = save_budget(client, eur, identity, device_id="synthetic-a")
        conflicted = save_budget(client, usd, identity, device_id="synthetic-b")
        loaded = client.get("/api/config/user-configs")

    assert saved.status_code == 200
    assert conflicted.status_code == 409
    assert conflicted.json()["detail"]["code"] == "budget_base_currency_conflict"
    budget = loaded.json()["configs"][KEY]
    assert budget["baseCurrency"] == "EUR"
    assert budget["years"]["2026"]["months"]["1"]["manualEntries"] == {"Salary": 100}


def test_budget_reset_rejects_a_different_namespace_without_quarantining(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    budget_path = configs_dir / "budget.json"
    budget_path.write_bytes(b"{invalid")
    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs/repair",
            json={"namespaceId": "dir:v1:" + "0" * 64, "key": "meridian:budget", "action": "reset"},
        )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "data_namespace_changed"
    assert budget_path.read_bytes() == b"{invalid"
    assert list(configs_dir.iterdir()) == [budget_path]


def test_budget_and_networth_keep_their_separate_logical_clock_contracts():
    earlier = "2026-01-01T00:00:00.123001Z"
    later = "2026-01-01T00:00:00.123002Z"
    assert budget_config._budget_timestamp_value(later) - budget_config._budget_timestamp_value(earlier) == 1
    assert config_store._timestamp_value(later) == config_store._timestamp_value(earlier)
    assert config_store._timestamp_value("nwts:123456789012345678901") == 123456789012345678901
