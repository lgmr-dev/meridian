import copy
import json
from itertools import permutations
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from server import api
from server.features.budget import config as budget_config
from server.platform import runtime
from tests.budget_api_helpers import KEY, budget_save_body


def transaction() -> dict:
    return {
        "id": "synthetic-review",
        "date": "2026-01-05",
        "amount": -60,
        "currency": "EUR",
        "payee": "Our dinner",
        "note": "Three fifths",
        "tag": None,
        "updatedAt": "2026-01-06T00:00:00.000Z",
        "importSource": {
            "date": "2026-01-05",
            "amount": -100,
            "currency": "EUR",
            "bank": "DKB",
            "payee": "Synthetic restaurant",
            "description": "Bank description",
        },
        "householdShare": {"numerator": 3, "denominator": 5},
    }


def test_source_projection_cross_runtime_equal_clock_float_and_unicode_order() -> None:
    fixture = json.loads((Path(__file__).parent / "fixtures" / "budget_source_evidence_order.json").read_text())
    for field, values_key, expected_key in [
        ("amount", "amounts", "orderedAmounts"),
        ("payee", "payees", "orderedPayees"),
    ]:
        records = []
        for value in fixture[values_key]:
            record = transaction()
            record.pop("householdShare")
            record["importSource"][field] = value
            records.append(record)

        def merged(items):
            result = items[0]
            for item in items[1:]:
                result = budget_config._retain_budget_import_source(result, item)
            return result

        forward, reverse = merged(records), merged(list(reversed(records)))
        assert forward["importSourceEvidence"] == reverse["importSourceEvidence"]
        sources = {
            budget_config._budget_merge_tie_key(entry["source"]): entry["source"]
            for entry in forward["importSourceEvidence"]
        }
        assert [sources[key][field] for key in sorted(sources)] == fixture[expected_key]


@pytest.mark.parametrize("moved", [False, True])
def test_competing_legacy_source_snapshots_converge_in_complete_configs(moved: bool) -> None:
    a = transaction()
    a.pop("householdShare")
    a.update(amount=-80, updatedAt="2026-01-02T00:00:00.000Z")
    b = copy.deepcopy(a)
    b.update(amount=-70, updatedAt="2026-01-04T00:00:00.000Z")
    b["importSource"]["amount"] = -120
    c = {key: value for key, value in a.items() if key != "importSource"}
    c.update(amount=-90, updatedAt="2026-01-05T00:00:00.000Z")

    def config(record):
        return {
            "baseCurrency": "EUR",
            "fxRates": {},
            "imports": {"appliedHashes": []},
            "years": {
                "2026": {
                    "type": "dynamic",
                    "groups": [],
                    "months": {"1": {"transactions": [record], "manualEntries": {}}},
                }
            },
        }

    inputs = [config(record) for record in (a, b, c)]
    for value in inputs:
        value["years"]["2026"]["months"]["1"].update(
            transactionTombstones={}, imports=[], importBatchTombstones={}, manualEntryMeta={}, manualEntryItemIds={}
        )
    if moved:
        c.update(date="2026-02-05", movedFromPeriod="2026-01")
        months = inputs[2]["years"]["2026"]["months"]
        months["2"] = months["1"]
        months["1"] = {
            "transactions": [],
            "manualEntries": {},
            "manualEntryMeta": {},
            "manualEntryItemIds": {},
            "imports": [],
            "importBatchTombstones": {},
            "transactionTombstones": {c["id"]: c["updatedAt"]},
        }
    canonical = None
    for left, middle, right in permutations(inputs):
        result = budget_config._merge_budget_configs(budget_config._merge_budget_configs(left, middle), right)
        assert result == budget_config._merge_budget_configs(left, budget_config._merge_budget_configs(middle, right))
        canonical = canonical or result
        assert result == canonical
        saved = result["years"]["2026"]["months"]["2" if moved else "1"]["transactions"][0]
        assert saved["amount"] == -90
        assert {entry["source"]["amount"] for entry in saved["importSourceEvidence"] if "source" in entry} == {
            -100,
            -120,
        }
        for replay in inputs:
            assert budget_config._merge_budget_configs(result, replay) == result
        budget_config._validate_budget_transaction_review(saved)


def test_conflicting_source_currencies_anchor_legacy_split_without_reinterpretation() -> None:
    legacy = transaction()
    peer = {**transaction(), "updatedAt": "2026-01-07T00:00:00.000Z"}
    peer.pop("householdShare")
    peer["importSource"] = {**legacy["importSource"], "amount": -10, "currency": "JPY"}
    merged = budget_config._retain_budget_import_source(peer, legacy)
    assert merged["amount"] == -60
    assert merged["importSource"]["currency"] == "JPY"
    assert merged["householdShareIntent"] == {
        "value": {"numerator": 3, "denominator": 5, "baseAmount": -100},
        "currency": "EUR",
        "updatedAt": legacy["updatedAt"],
    }
    assert merged["householdShare"] == merged["householdShareIntent"]["value"]
    budget_config._validate_budget_transaction_review(merged)
    assert budget_config._retain_budget_import_source({**peer, "currency": "JPY"}, legacy)["householdShare"] is None
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_transaction_review(
            {**legacy, "importSourceEvidence": merged["importSourceEvidence"]}
        )
    del merged["householdShareIntent"]["currency"]
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_transaction_review(merged)


@pytest.mark.parametrize(
    "evidence",
    [
        None,
        {},
        [],
        [{}],
        [{"source": None}],
        [{"fingerprint": 3}],
        [{"fingerprint": ""}],
        [{"fingerprint": "x", "unknown": True}],
        [{"fingerprint": str(i)} for i in range(257)],
    ],
)
def test_source_evidence_boundary_rejects_malformed_and_oversized_sets(evidence: object) -> None:
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_transaction_review({**transaction(), "importSourceEvidence": evidence})


def test_source_evidence_union_never_truncates_at_bound() -> None:
    left = {"importSourceEvidence": [{"fingerprint": str(i)} for i in range(256)]}
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._retain_budget_import_source(left, {"importFingerprint": "extra"})


@pytest.mark.parametrize(
    "amount,currency,numerator,denominator,expected",
    [
        (-100, "EUR", 3, 5, -60),
        (100, "EUR", 3, 5, 60),
        (-0.01, "EUR", 1, 2, -0.01),
        (0.01, "EUR", 1, 2, 0.01),
        (-1.005, "EUR", 1, 1, -1.01),
        (100, "JPY", 1, 3, 33),
        (-1, "KWD", 1, 3, -0.333),
        (1, "CLF", 1, 3, 0.3333),
        (-100, "EUR", 0, 5, 0),
        (0, "EUR", 1, 1, 0),
    ],
)
def test_household_share_exact_minor_units(
    amount: float, currency: str, numerator: int, denominator: int, expected: float
) -> None:
    assert (
        budget_config._budget_household_share_amount(
            amount, currency, {"numerator": numerator, "denominator": denominator}
        )
        == expected
    )


@pytest.mark.parametrize(
    "share",
    [
        {"numerator": 1, "denominator": 0},
        {"numerator": -1, "denominator": 2},
        {"numerator": 3, "denominator": 2},
        {"numerator": 1.5, "denominator": 2},
        {"numerator": True, "denominator": 2},
        {"numerator": 1, "denominator": 1_000_001},
        {"numerator": "1", "denominator": 2},
        {"numerator": 1, "denominator": 2, "baseAmount": float("inf")},
        {"numerator": 1, "denominator": 2, "baseAmount": "-80"},
        {"numerator": 1, "denominator": 2, "baseAmount": None},
        {"numerator": 1, "denominator": 2, "baseAmount": 10**400},
        None,
    ],
)
def test_household_share_rejects_invalid_fraction(share: object) -> None:
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._budget_household_share_amount(-100, "EUR", share)


@pytest.mark.parametrize(
    "patch",
    [
        {"amount": -61},
        {"currency": "USD"},
        {"importSource": None},
        {"householdShare": {"numerator": True, "denominator": 5}},
    ],
)
def test_review_metadata_is_fail_closed(patch: dict) -> None:
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_transaction_review({**transaction(), **patch})


def test_review_rejects_overflowing_json_integer_without_conversion_failure() -> None:
    record = transaction()
    record["importSource"]["amount"] = 10**400
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_transaction_review(record)


@pytest.mark.parametrize("share", [[], "invalid"])
def test_active_share_rejects_nonobject_at_boundary(share: object) -> None:
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_transaction_review({**transaction(), "householdShare": share})


def test_additive_review_legacy_shape_and_merge() -> None:
    reviewed = transaction()
    budget_config._validate_budget_transaction_review(reviewed)
    legacy = {key: value for key, value in reviewed.items() if key not in {"importSource", "householdShare"}}
    budget_config._validate_budget_transaction_review(legacy)
    legacy["updatedAt"] = "2026-01-07T00:00:00.000Z"
    legacy["note"] = "Newer note"
    for left, right in [(reviewed, legacy), (legacy, reviewed)]:
        merged, _ = budget_config._merge_budget_transactions([left], [right], 0, 0, {})
        assert merged[0]["note"] == "Newer note"
        assert merged[0]["importSource"] == reviewed["importSource"]
        assert merged[0]["householdShare"] == {**reviewed["householdShare"], "baseAmount": -100}
    legacy["currency"] = "USD"
    merged, _ = budget_config._merge_budget_transactions([reviewed], [legacy], 0, 0, {})
    assert merged[0]["householdShare"] is None
    budget_config._validate_budget_transaction_review(merged[0])


def test_reviewed_split_base_is_separate_from_immutable_bank_amount() -> None:
    reviewed = transaction()
    reviewed["amount"] = -48
    reviewed["importSource"]["amount"] = -180
    reviewed["householdShare"]["baseAmount"] = -80
    reviewed["householdShareIntent"] = {
        "value": copy.deepcopy(reviewed["householdShare"]),
        "updatedAt": reviewed["updatedAt"],
    }
    budget_config._validate_budget_transaction_review(reviewed)
    legacy = {
        key: value
        for key, value in reviewed.items()
        if key not in {"importSource", "householdShare", "householdShareIntent"}
    }
    legacy["updatedAt"] = "2026-01-07T00:00:00.000Z"
    for left, right in [(reviewed, legacy), (legacy, reviewed)]:
        merged, _ = budget_config._merge_budget_transactions([left], [right], 0, 0, {})
        assert merged[0]["amount"] == -48
        assert merged[0]["householdShare"]["baseAmount"] == -80
        assert merged[0]["importSource"]["amount"] == -180
        budget_config._validate_budget_transaction_review(merged[0])
    invalid = copy.deepcopy(reviewed)
    invalid["householdShare"]["baseAmount"] = -180
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_transaction_review(invalid)


def test_equal_clock_base_tie_converges_without_financial_rewrite() -> None:
    left = transaction()
    left["amount"] = 0
    left["householdShare"] = {"numerator": 0, "denominator": 5, "baseAmount": -80}
    right = copy.deepcopy(left)
    right["householdShare"]["baseAmount"] = -40
    forward, _ = budget_config._merge_budget_transactions([left], [right], 0, 0, {})
    reverse, _ = budget_config._merge_budget_transactions([right], [left], 0, 0, {})
    assert forward == reverse
    assert forward[0]["householdShare"]["baseAmount"] == -40


def test_old_client_move_retains_bank_source_and_share() -> None:
    reviewed = transaction()
    moved = {key: value for key, value in reviewed.items() if key not in {"importSource", "householdShare"}}
    moved.update(date="2026-02-05", updatedAt="2026-01-07T00:00:00.000Z", movedFromPeriod="2026-01")
    config = {
        "years": {
            "2026": {
                "type": "dynamic",
                "months": {
                    "1": {"transactions": [reviewed]},
                    "2": {"transactions": [moved]},
                },
            }
        }
    }
    merged = budget_config._reconcile_budget_transaction_locations(config)
    assert merged["years"]["2026"]["months"]["1"]["transactions"] == []
    saved = merged["years"]["2026"]["months"]["2"]["transactions"][0]
    assert saved["importSource"] == reviewed["importSource"]
    assert saved["householdShare"] == {**reviewed["householdShare"], "baseAmount": -100}
    original = copy.deepcopy(config)
    original["years"]["2026"]["months"].pop("2")
    peer = copy.deepcopy(config)
    peer["years"]["2026"]["months"]["1"] = {
        "transactions": [],
        "transactionTombstones": {reviewed["id"]: moved["updatedAt"]},
    }
    for left, right in [(original, peer), (peer, original)]:
        merged = budget_config._merge_budget_configs(left, right)
        assert merged["years"]["2026"]["months"]["1"]["transactions"] == []
        saved = merged["years"]["2026"]["months"]["2"]["transactions"][0]
        assert saved["importSource"] == reviewed["importSource"]
        assert saved["householdShare"] == {**reviewed["householdShare"], "baseAmount": -100}


def test_equal_clock_review_merge_stays_idempotent_with_additive_fields() -> None:
    reviewed = transaction()
    reviewed["note"] = "Retain"
    legacy = {key: value for key, value in reviewed.items() if key not in {"importSource", "householdShare"}}
    legacy["note"] = "New note"
    merged, _ = budget_config._merge_budget_transactions([reviewed], [legacy], 0, 0, {})
    for other in (reviewed, legacy):
        assert budget_config._merge_budget_transactions(merged, [other], 0, 0, {})[0] == merged
        assert budget_config._merge_budget_transactions([other], merged, 0, 0, {})[0] == merged


def test_independent_share_intent_is_associative_dormant_and_explicitly_clearable() -> None:
    a = transaction()
    a["householdShareIntent"] = {"value": a["householdShare"], "updatedAt": a["updatedAt"]}
    b = {
        key: value for key, value in a.items() if key not in {"householdShare", "householdShareIntent", "importSource"}
    }
    b.update(amount=-70, updatedAt="2026-01-07T00:00:00.000Z")
    c = {**b, "amount": -60, "updatedAt": "2026-01-08T00:00:00.000Z"}

    def merge(left: dict, right: dict) -> dict:
        return budget_config._merge_budget_transactions([left], [right], 0, 0, {})[0][0]

    anchored_share = {**a["householdShare"], "baseAmount": -100}
    anchored_intent = {**a["householdShareIntent"], "value": anchored_share, "currency": "EUR"}

    for left, middle, right in permutations([a, b, c]):
        result = merge(merge(left, middle), right)
        assert result == merge(left, merge(middle, right))
        assert result["amount"] == -60
        assert result["householdShare"] == anchored_share
        assert result["householdShareIntent"] == anchored_intent
        for replay in (a, b, c):
            assert merge(result, replay) == result
        budget_config._validate_budget_transaction_review(result)
    dormant = merge(a, b)
    assert dormant["amount"] == -70 and dormant["householdShare"] is None
    assert dormant["householdShareIntent"] == anchored_intent
    currency_change = merge(a, {**c, "currency": "USD"})
    assert currency_change["householdShare"] is None
    assert currency_change["householdShareIntent"] == anchored_intent
    cleared = {
        **a,
        "updatedAt": "2026-01-09T00:00:00.000Z",
        "householdShare": None,
        "householdShareIntent": {"value": None, "updatedAt": "2026-01-09T00:00:00.000Z"},
    }
    for order in permutations([a, b, c]):
        result = cleared
        for record in order:
            result = merge(result, record)
        assert result["householdShare"] is None
        assert result["householdShareIntent"] == cleared["householdShareIntent"]


@pytest.mark.asyncio
async def test_review_roundtrip_and_invalid_amount_rejection(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    config = {
        "baseCurrency": "EUR",
        "fxRates": {},
        "imports": {"appliedHashes": []},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {"1": {"transactions": [transaction()], "manualEntries": {}}},
            }
        },
    }
    reviewed = config["years"]["2026"]["months"]["1"]["transactions"][0]
    reviewed["householdShareIntent"] = {"value": reviewed["householdShare"], "updatedAt": reviewed["updatedAt"]}
    async with AsyncClient(transport=ASGITransport(app=api.app), base_url="http://test") as client:
        payload = {"namespaceId": runtime._data_namespace_id(), "initialConfig": config}
        response = await client.post("/api/config/budget-preview/create", json=payload)
        assert response.status_code == 200
        loaded = (await client.get("/api/config/user-configs")).json()["configs"][KEY]
        saved = loaded["years"]["2026"]["months"]["1"]["transactions"][0]
        assert saved["amount"] == -60
        assert saved["importSource"] == transaction()["importSource"]
        assert saved["householdShare"] == {"numerator": 3, "denominator": 5}
        assert saved["householdShareIntent"] == reviewed["householdShareIntent"]
        invalid = copy.deepcopy(loaded)
        invalid["years"]["2026"]["months"]["1"]["transactions"][0]["amount"] = -61
        response = await client.post(
            "/api/config/budget-preview", json=budget_save_body(invalid, loaded["_budgetDataset"])
        )
        body = response.json()
        assert response.status_code == 422 or body.get("errors") or body.get("issues")
        after = (await client.get("/api/config/user-configs")).json()["configs"][KEY]
        assert after == loaded
