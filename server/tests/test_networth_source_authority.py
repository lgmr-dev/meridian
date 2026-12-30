from server.features.networth.config import _migrate_networth_config, _validate_networth_config


def _config(account):
    return {
        "schemaVersion": 1,
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "snapshots": [
            {
                "id": "snapshot-1",
                "date": "2026-01-31",
                "label": "31/01/2026",
                "accounts": [account],
                "cashflows": [],
            }
        ],
    }


def test_legacy_currency_current_value_migration_is_idempotent():
    legacy = _config(
        {
            "id": "account-1",
            "name": "Demo Cash",
            "person": "Demo",
            "category": "Cash",
            "currency": "EUR",
            "currentValue": 35_000,
        }
    )

    first = _migrate_networth_config(legacy)
    second = _migrate_networth_config(first)
    account = first["snapshots"][0]["accounts"][0]

    assert account["mode"] == "manual"
    assert account["baseCurrency"] == "EUR"
    assert account["EUR"] == 35_000
    assert account["manualBalances"] == {"EUR": 35_000}
    assert second == first
    _validate_networth_config(first)


def test_legacy_current_value_outranks_injected_zero_currency_caches():
    legacy = _config(
        {
            "id": "account-1",
            "name": "Legacy CHF cash",
            "person": "Demo",
            "category": "Cash",
            "currency": "CHF",
            "currentValue": 1_200,
            "EUR": 0,
            "BRL": 0,
        }
    )
    legacy["displayCurrencies"] = ["EUR", "CHF"]

    migrated = _migrate_networth_config(legacy)

    assert migrated["snapshots"][0]["accounts"][0]["manualBalances"] == {"CHF": 1_200}
    assert _migrate_networth_config(migrated) == migrated
    _validate_networth_config(migrated)


def test_present_manual_balance_map_stays_authoritative_over_legacy_current_value():
    value = _config(
        {
            "id": "account-1",
            "mode": "manual",
            "name": "Mapped cash",
            "person": "Demo",
            "category": "Cash",
            "currency": "CHF",
            "currentValue": 1_200,
            "EUR": 0,
            "manualBalances": {},
        }
    )

    migrated = _migrate_networth_config(value)

    assert migrated["snapshots"][0]["accounts"][0]["manualBalances"] == {}
    _validate_networth_config(migrated)


def test_existing_manual_balance_is_not_replaced_by_legacy_current_value():
    value = _config(
        {
            "id": "account-1",
            "name": "Demo Cash",
            "person": "Demo",
            "category": "Cash",
            "currency": "EUR",
            "currentValue": 35_000,
            "manualBalances": {"EUR": 42_000},
        }
    )

    migrated = _migrate_networth_config(value)

    assert migrated["snapshots"][0]["accounts"][0]["manualBalances"] == {"EUR": 42_000}
    assert "EUR" not in migrated["snapshots"][0]["accounts"][0]


def test_present_empty_manual_balance_map_is_not_backfilled_from_stale_cache():
    value = _config(
        {
            "id": "account-1",
            "mode": "manual",
            "name": "Unvalued",
            "person": "Demo",
            "category": "Cash",
            "baseCurrency": "EUR",
            "EUR": 999_999,
            "manualBalances": {},
        }
    )

    migrated = _migrate_networth_config(value)

    assert migrated["snapshots"][0]["accounts"][0]["manualBalances"] == {}
    _validate_networth_config(migrated)


def test_legacy_direct_denominations_are_preserved_in_the_authoritative_map():
    value = _config(
        {
            "id": "account-1",
            "name": "Legacy cash",
            "person": "Demo",
            "category": "Cash",
            "EUR": 100,
            "BRL": 550,
        }
    )

    migrated = _migrate_networth_config(value)

    assert migrated["snapshots"][0]["accounts"][0]["manualBalances"] == {
        "EUR": 100,
        "BRL": 550,
    }
    _validate_networth_config(migrated)
