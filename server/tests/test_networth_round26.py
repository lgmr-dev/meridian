import copy
import json

from fastapi.testclient import TestClient

from server import api
from server.features.networth import config as networth_config
from server.platform import runtime


def _legacy_duplicate_tag_config():
    return {
        "schemaVersion": 1,
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "availableTags": ["Alex", "Alex", "Partner", "Household", "Household"],
        "availableAssetClasses": [],
        "groupTagWeights": {"Joint": {"Alex": 0.5, "Partner": 0.5}},
        "snapshots": [
            {
                "id": "snapshot-1",
                "date": "2026-01-01",
                "label": "01/01/2026",
                "accounts": [
                    {
                        "id": "account-1",
                        "person": "Joint",
                        "category": "Cash",
                        "name": "Cash",
                        "mode": "manual",
                        "baseCurrency": "EUR",
                        "manualBalances": {"EUR": 100},
                        "tags": ["Household", "Household"],
                    }
                ],
                "cashflows": [],
                "groupTags": {"Joint": ["Alex", "Alex", "Partner"]},
                "groupTagWeights": {"Joint": {"Alex": 0.5, "Partner": 0.5}},
                "categoryTags": {'category-v2:["Joint","Cash"]': ["Household", "Household"]},
                "categoryAssetClasses": {},
                "fxRates": {},
            }
        ],
    }


def test_legacy_duplicate_tag_membership_migrates_idempotently_before_write():
    legacy = _legacy_duplicate_tag_config()
    networth_config._validate_networth_config(legacy)

    migrated = networth_config._migrate_networth_config(legacy)

    assert migrated["availableTags"] == ["Alex", "Partner", "Household"]
    assert migrated["snapshots"][0]["groupTags"]["Joint"] == ["Alex", "Partner"]
    assert migrated["snapshots"][0]["categoryTags"]['category-v2:["Joint","Cash"]'] == ["Household"]
    assert migrated["snapshots"][0]["accounts"][0]["tags"] == ["Household"]
    assert networth_config._migrate_networth_config(migrated) == migrated
    networth_config._validate_networth_write_config(migrated)


def test_write_validation_rejects_duplicate_tag_membership_until_migrated():
    legacy = _legacy_duplicate_tag_config()

    try:
        networth_config._validate_networth_write_config(legacy)
    except ValueError as exc:
        assert "unique tag membership" in str(exc)
    else:
        raise AssertionError("duplicate tag membership crossed the strict write boundary")

    canonical = networth_config._migrate_networth_config(copy.deepcopy(legacy))
    networth_config._validate_networth_write_config(canonical)


def test_api_post_commits_canonical_unique_tag_membership(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    with TestClient(api.app) as client:
        response = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": _legacy_duplicate_tag_config()},
                "namespaceId": runtime._data_namespace_id(),
                "deviceId": "synthetic-device",
            },
        )

    assert response.status_code == 200
    committed = response.json()["configs"]["meridian:networth"]
    assert committed["availableTags"] == ["Alex", "Partner", "Household"]
    assert committed["snapshots"][0]["groupTags"]["Joint"] == ["Alex", "Partner"]
    stored = json.loads((tmp_path / "configs" / "networth.json").read_text(encoding="utf-8"))
    assert stored == committed
