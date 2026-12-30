import copy

import pytest

from server.features.networth import config as networth_config


def config(target=None):
    return {
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "snapshots": [
            {
                "id": "snapshot",
                "date": "2026-01-31",
                "label": "31/01/2026",
                "accounts": [{"id": "account", "cash": 8, "cashCurrency": "EUR", "cashTarget": target}],
            }
        ],
    }


@pytest.mark.parametrize(
    "target",
    [
        0,
        {},
        {"amount": -1, "currency": "EUR"},
        {"amount": "10", "currency": "EUR"},
        {"amount": True, "currency": "EUR"},
        {"amount": 10**400, "currency": "EUR"},
        {"amount": -(10**400), "currency": "EUR"},
        {"amount": float("inf"), "currency": "EUR"},
        {"amount": 10, "currency": "eur"},
        {"amount": 10, "currency": None},
    ],
)
def test_rejects_malformed_cash_target(target):
    with pytest.raises(ValueError, match="cashTarget"):
        networth_config._validate_networth_config(config(target))


@pytest.mark.parametrize("target", [None, {"amount": 0, "currency": "EUR"}, {"amount": 20, "currency": "USD"}])
def test_accepts_disabled_zero_and_currency_bound_target_without_mutation(target):
    value = config(target)
    before = copy.deepcopy(value)
    networth_config._validate_networth_config(value)
    assert value == before


def test_legacy_account_without_target_stays_absent():
    value = config()
    del value["snapshots"][0]["accounts"][0]["cashTarget"]
    networth_config._validate_networth_config(value)
    assert "cashTarget" not in value["snapshots"][0]["accounts"][0]


@pytest.mark.parametrize("target", [None, {"amount": 500, "currency": "USD"}])
def test_merge_keeps_target_atomic_and_newer_disable_wins(target):
    older = config({"amount": 3000, "currency": "EUR"})
    newer = config(target)
    for value, stamp in [(older, "nwts:10"), (newer, "nwts:20")]:
        value["_mergeMeta"] = {"entityFields": {"snapshot:snapshot/account:account": {"cashTarget": stamp}}}
    for merged in [networth_config._merge_networth(older, newer), networth_config._merge_networth(newer, older)]:
        assert merged["snapshots"][0]["accounts"][0]["cashTarget"] == target
