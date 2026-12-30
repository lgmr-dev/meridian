import json
from pathlib import Path

import pytest

from server.features.budget import config as budget_config
from server.platform import config_store, user_configs

CLOCKS = json.loads((Path(__file__).parents[2] / "tests/fixtures/budget_legacy_clock_authority.json").read_text())


@pytest.mark.parametrize("field", CLOCKS["fields"])
@pytest.mark.parametrize("version", [None, 1])
def test_legacy_alias_preserves_newer_financial_authority_and_microseconds(field, version):
    raw = json.loads((Path(__file__).parents[2] / "tests/fixtures/budget_legacy_missing_currency.json").read_text())
    if version is not None:
        raw["schemaVersion"] = version
    tx = raw["years"]["2026"]["months"]["1"]["transactions"][0]
    tx.update({"id": "legacy-tx", field: CLOCKS["newer"]})
    current = budget_config._prepare_budget_config_for_persistence(raw)
    assert current["years"]["2026"]["months"]["1"]["transactions"][0]["updatedAt"] == CLOCKS["newer"]
    for deleted in (False, True):
        stale = json.loads(json.dumps(current))
        month = stale["years"]["2026"]["months"]["1"]
        if deleted:
            month["transactions"] = []
            month["transactionTombstones"] = {"legacy-tx": CLOCKS["older"]}
        else:
            month["transactions"][0].update({"amount": 50, "updatedAt": CLOCKS["older"]})
        for first, second in ((stale, current), (current, stale)):
            transactions = budget_config._merge_budget_configs(first, second)["years"]["2026"]["months"]["1"][
                "transactions"
            ]
            assert len(transactions) == 1
            assert transactions[0]["amount"] == 100
            assert transactions[0]["updatedAt"] == CLOCKS["newer"]


@pytest.mark.parametrize("version", [None, 1])
def test_missing_currency_legacy_identity_matches_frontend_before_defaulting(version):
    legacy = json.loads(
        (Path(__file__).parents[2] / "tests/fixtures/budget_legacy_missing_currency.json").read_text(encoding="utf-8")
    )
    legacy["baseCurrency"] = "BRL"
    if version is not None:
        legacy["schemaVersion"] = version
    expected_id = budget_config._budget_legacy_id("transaction", "2026", "1", 0, "2026-01-01", 100, "", "", "")
    normalized = budget_config._normalize_budget_config(legacy)
    transaction = normalized["years"]["2026"]["months"]["1"]["transactions"][0]
    assert transaction["currency"] == "BRL"
    assert transaction["id"] == expected_id
    assert budget_config._normalize_budget_config(normalized) == normalized
    transaction["id"] = "already-persisted-exact-id"
    assert (
        budget_config._normalize_budget_config(normalized)["years"]["2026"]["months"]["1"]["transactions"][0]["id"]
        == "already-persisted-exact-id"
    )


def test_reimporting_frontend_migrated_missing_currency_legacy_record_keeps_one_amount(tmp_path):
    legacy = json.loads(
        (Path(__file__).parents[2] / "tests/fixtures/budget_legacy_missing_currency.json").read_text(encoding="utf-8")
    )
    browser_v2 = budget_config._normalize_budget_config(legacy)
    browser_v2["years"]["2026"]["months"]["1"]["transactions"][0]["id"] = budget_config._budget_legacy_id(
        "transaction", "2026", "1", 0, "2026-01-01", 100, "", "", ""
    )
    for index, (existing, incoming) in enumerate(((legacy, browser_v2), (browser_v2, legacy))):
        path = tmp_path / f"budget-{index}.json"
        config_store._atomic_write_json(
            path,
            config_store._with_config_meta(
                existing, {"deviceId": "current", "writtenAt": "2000-01-01T00:00:00.000Z", "version": 1}
            ),
        )
        user_configs._commit_user_config(
            path,
            "meridian:budget",
            incoming,
            {"deviceId": "incoming", "writtenAt": "2000-01-01T00:00:01.000Z", "version": 2},
        )
        committed = budget_config._prepare_budget_config_for_persistence(json.loads(path.read_text(encoding="utf-8")))
        transactions = committed["years"]["2026"]["months"]["1"]["transactions"]
        assert len(transactions) == 1
        assert sum(tx["amount"] for tx in transactions) == 100
