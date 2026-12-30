import copy

import pytest

from server.features.networth import config as networth_config

STATEMENT_ID = "a" * 64
PROVIDER_ACCOUNT_ID = "synthetic-provider-account"


def _account(account_id: str) -> dict:
    return {
        "id": account_id,
        "person": "Alex",
        "category": "Broker",
        "name": account_id,
        "mode": "structured",
        "baseCurrency": "EUR",
        "cashCurrency": "EUR",
        "cash": 0,
        "cashKnown": True,
        "tags": [],
        "assetClasses": [],
        "brokerBinding": {"provider": "ibkr", "accountId": PROVIDER_ACCOUNT_ID},
        "appliedImportIds": [STATEMENT_ID],
    }


def _snapshot(snapshot_id: str, date: str, accounts: list[dict]) -> dict:
    year, month, day = date.split("-")
    return {
        "id": snapshot_id,
        "date": date,
        "label": f"{day}/{month}/{year}",
        "totals": {"EUR": 0},
        "fxRates": {},
        "cashflows": [],
        "accounts": accounts,
    }


def _config(snapshots: list[dict]) -> dict:
    return {
        "schemaVersion": 1,
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "availableTags": [],
        "availableAssetClasses": [],
        "groupTagWeights": {},
        "snapshots": snapshots,
    }


def test_validation_rejects_duplicate_broker_and_delivery_ownership_within_snapshot():
    first = _account("account-a")
    duplicate_binding = _account("account-b")
    duplicate_binding["appliedImportIds"] = ["b" * 64]
    candidate = _config([_snapshot("snapshot-1", "2026-05-19", [first, duplicate_binding])])

    with pytest.raises(ValueError, match="broker binding"):
        networth_config._validate_networth_config(candidate)

    duplicate_delivery = _account("account-b")
    duplicate_delivery["brokerBinding"]["accountId"] = "different-provider-account"
    candidate = _config([_snapshot("snapshot-1", "2026-05-19", [first, duplicate_delivery])])

    with pytest.raises(ValueError, match="statement delivery"):
        networth_config._validate_networth_config(candidate)


def test_validation_accepts_same_broker_and_delivery_across_historical_snapshots():
    candidate = _config(
        [
            _snapshot("snapshot-1", "2026-05-19", [_account("account-a")]),
            _snapshot("snapshot-2", "2026-05-20", [_account("account-b")]),
        ]
    )

    networth_config._validate_networth_config(candidate)
    networth_config._validate_networth_write_config(copy.deepcopy(candidate))
