import json

import pytest
from fastapi.testclient import TestClient

from server import api
from server.features.networth import config as networth_config
from server.platform import runtime


def _config(*, target_mode="pct", class_target=100, holding_target=100):
    return {
        "schemaVersion": 1,
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "availableTags": [],
        "availableAssetClasses": ["Stocks"],
        "groupTagWeights": {},
        "snapshots": [
            {
                "id": "snapshot-1",
                "date": "2026-01-31",
                "label": "31/01/2026",
                "totals": {"EUR": 100},
                "persons": {},
                "fxRates": {},
                "accounts": [
                    {
                        "id": "account-1",
                        "name": "Synthetic account",
                        "person": "Synthetic owner",
                        "category": "Broker",
                        "mode": "structured",
                        "baseCurrency": "EUR",
                        "cashCurrency": "EUR",
                        "cashKnown": True,
                        "cash": 0,
                        "targetMode": target_mode,
                        "rebalanceMode": "invest",
                        "assetClasses": [
                            {
                                "id": "class-1",
                                "name": "Stocks",
                                "target": class_target,
                                "holdings": [
                                    {
                                        "id": "holding-1",
                                        "ticker": "SYN",
                                        "currency": "EUR",
                                        "qty": 1,
                                        "costBasis": 80,
                                        "costBasisKnown": True,
                                        "currentValue": 100,
                                        "target": holding_target,
                                    }
                                ],
                            }
                        ],
                    }
                ],
                "cashflows": [],
                "groupTags": {},
                "groupTagWeights": {},
                "categoryTags": {},
                "categoryAssetClasses": {},
            }
        ],
    }


@pytest.mark.parametrize(
    "value",
    [
        _config(class_target=-1),
        _config(class_target=101),
        _config(holding_target=-1),
        _config(holding_target=101),
        _config(target_mode="cash", class_target=-1),
        _config(target_mode="cash", holding_target=-1),
    ],
)
def test_new_networth_writes_reject_out_of_range_targets(value):
    networth_config._validate_networth_config(value)
    with pytest.raises(ValueError, match="target must be"):
        networth_config._validate_networth_write_config(value)


@pytest.mark.parametrize(
    "value",
    [
        _config(class_target=0, holding_target=100),
        _config(class_target=100, holding_target=0),
        _config(target_mode="cash", class_target=0, holding_target=0),
    ],
)
def test_new_networth_writes_accept_target_boundaries(value):
    networth_config._validate_networth_write_config(value)


def test_legacy_invalid_target_remains_readable_but_cannot_be_written(tmp_path, monkeypatch):
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir()
    legacy = _config(class_target=101)
    (configs_dir / "networth.json").write_text(json.dumps(legacy), encoding="utf-8")
    monkeypatch.setattr(runtime, "get_data_dir", lambda: str(tmp_path))

    with TestClient(api.app) as client:
        loaded = client.get("/api/config/user-configs")
        rejected = client.post(
            "/api/config/user-configs",
            json={
                "configs": {"meridian:networth": legacy},
                "namespaceId": runtime._data_namespace_id(),
                "deviceId": "synthetic-device",
            },
        )

    assert loaded.status_code == 200
    assert (
        loaded.json()["configs"]["meridian:networth"]["snapshots"][0]["accounts"][0]["assetClasses"][0]["target"] == 101
    )
    assert rejected.status_code == 422
    assert json.loads((configs_dir / "networth.json").read_text(encoding="utf-8")) == legacy
