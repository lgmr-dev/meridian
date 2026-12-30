import pytest

from server.features.networth import config as networth_config
from server.platform.market_data import routes as market_data_routes


def _config(account=None):
    snapshot = {
        "id": "snapshot-1",
        "date": "2026-01-31",
        "label": "31/01/2026",
        "accounts": [] if account is None else [account],
        "cashflows": [],
    }
    return {
        "schemaVersion": 1,
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "availableTags": [],
        "availableAssetClasses": ["Equity"],
        "groupTagWeights": {},
        "snapshots": [snapshot],
    }


def test_schema_marker_distinguishes_absent_legacy_state_from_present_null():
    legacy = _config()
    del legacy["schemaVersion"]
    networth_config._validate_networth_config(legacy)
    assert networth_config._migrate_networth_config(legacy)["schemaVersion"] == 1

    malformed = {**legacy, "schemaVersion": None}
    with pytest.raises(ValueError, match="schemaVersion"):
        networth_config._validate_networth_config(malformed)
    with pytest.raises(ValueError, match="schemaVersion"):
        networth_config._migrate_networth_config(malformed)


def test_backend_legacy_source_detection_ignores_blank_all_zero_holding_placeholder():
    legacy = _config(
        {
            "id": "account-1",
            "name": "Savings",
            "person": "Alex",
            "category": "Cash",
            "EUR": 100,
            "assetClasses": [
                {
                    "id": "class-1",
                    "name": "Equity",
                    "holdings": [
                        {
                            "id": "holding-1",
                            "ticker": "",
                            "qty": 0,
                            "costBasis": 0,
                            "currentValue": 0,
                        }
                    ],
                }
            ],
        }
    )

    migrated = networth_config._migrate_networth_config(legacy)
    assert migrated["snapshots"][0]["accounts"][0]["manualBalances"] == {"EUR": 100}
    networth_config._validate_networth_config(migrated)


def test_currency_validation_route_preserves_provider_unavailability(monkeypatch):
    monkeypatch.setattr(
        market_data_routes,
        "fetch_fx_rate",
        lambda _base, _target: {
            "valid": False,
            "error_code": "provider_unavailable",
            "error": "synthetic private detail must not escape",
        },
    )

    assert market_data_routes.validate_currency(" EUR ") == {
        "valid": False,
        "code": "EUR",
        "error_code": "provider_unavailable",
    }


def test_currency_validation_rejects_malformed_codes_without_calling_provider(monkeypatch):
    def provider(_base, _target):
        pytest.fail("provider should not be called")

    monkeypatch.setattr(market_data_routes, "fetch_fx_rate", provider)

    assert market_data_routes.validate_currency("EU!") == {
        "valid": False,
        "code": "EU!",
        "error_code": "unsupported_currency",
    }
