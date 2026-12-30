import json

import pytest

from server.features.networth import config as networth_config
from server.platform import runtime, user_configs


@pytest.mark.parametrize("weight", [1, 2, 100])
@pytest.mark.parametrize("scope", ["global", "snapshot", "groupSplits"])
def test_legacy_full_membership_hydrates_without_rewriting(tmp_path, monkeypatch, weight, scope):
    weights = {"Synthetic group": {"Synthetic tag": weight}}
    snapshot = {"id": "s", "date": "2099-01-31", "accounts": []}
    document = {"baseCurrency": "EUR", "displayCurrencies": ["EUR"], "snapshots": [snapshot]}
    if scope == "snapshot":
        snapshot["groupTagWeights"] = weights
    else:
        document["groupSplits" if scope == "groupSplits" else "groupTagWeights"] = weights
    configs = tmp_path / "configs"
    configs.mkdir()
    saved = configs / "networth.json"
    original = json.dumps(document).encode("utf-8")
    saved.write_bytes(original)
    monkeypatch.setattr(runtime, "get_data_dir", lambda: str(tmp_path))

    response = user_configs.get_user_configs()

    assert response["issues"] == {}
    hydrated = response["configs"]["meridian:networth"]
    networth_config._validate_networth_write_config(hydrated)
    selected = hydrated["snapshots"][0] if scope == "snapshot" else hydrated
    assert selected["groupTagWeights"] == weights
    assert saved.read_bytes() == original


@pytest.mark.parametrize("weight", [-0.1, "100", None, float("inf")])
def test_invalid_membership_still_rejected(weight):
    with pytest.raises((ValueError, TypeError)):
        networth_config._validate_networth_config({"groupTagWeights": {"Synthetic": {"Tag": weight}}})
