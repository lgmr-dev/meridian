import pytest

from server.features.networth import config as networth_config
from server.platform import config_store

STALE_TS = "2099-01-01T00:00:00.000Z"
TOMBSTONE_TS = "2099-01-02T00:00:00.000Z"
ZOMBIE_META_TS = "2099-01-03T00:00:00.000Z"
NEWER_THAN_TOMBSTONE_TS = "2099-01-04T00:00:00.000Z"


def _snapshot(**patch):
    snapshot = {
        "id": "snap-x",
        "date": "2099-01-31",
        "label": "31/01/2099",
        "totals": {"EUR": 0},
        "persons": {},
        "fxRates": {},
        "accounts": [],
        "cashflows": [],
        "categoryAssetClasses": {},
    }
    snapshot.update(patch)
    return snapshot


def _cfg(**patch):
    config = {
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR"],
        "snapshots": [],
        "availableTags": [],
        "groupTagWeights": {},
        "availableAssetClasses": [],
    }
    config.update(patch)
    return config


def test_networth_nested_cardinality_accepts_limit_and_rejects_limit_plus_one():
    at_limit = _cfg(snapshots=[_snapshot(accounts=[{}] * networth_config._NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT)])
    networth_config._validate_networth_config(at_limit)

    above_limit = _cfg(snapshots=[_snapshot(accounts=[{}] * (networth_config._NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT + 1))])
    with pytest.raises(ValueError, match="accounts exceeds the supported limit"):
        networth_config._validate_networth_config(above_limit)


def _holding_branch(asset_class_id, timestamp, *, with_location=True, location_marker="destination"):
    holding = {
        "id": "holding-1",
        "ticker": "SYN",
        "currency": "EUR",
        "qty": 1,
        "currentValue": 100,
        "costBasis": 80,
        "costBasisKnown": True,
        "target": 100,
    }
    classes = [
        {
            "id": class_id,
            "name": class_id,
            "target": 100 if class_id == asset_class_id else 0,
            "holdings": [holding] if class_id == asset_class_id else [],
        }
        for class_id in ("class-a", "class-b", "class-c")
    ]
    snapshot_segments = [["snapshot", "snapshot-1"]]
    account_segments = networth_config._networth_entity_child_segments(snapshot_segments, "account", "account-1")
    source_segments = networth_config._networth_entity_child_segments(account_segments, "assetClass", "class-a")
    destination_segments = networth_config._networth_entity_child_segments(
        account_segments, "assetClass", asset_class_id
    )
    merge_meta = {
        "entityTombstones": {
            networth_config._networth_entity_identity_path(
                networth_config._networth_entity_child_segments(source_segments, "holding", "holding-1")
            ): timestamp
        },
        "collectionOrders": {
            networth_config._networth_collection_identity_path(source_segments, "holding"): timestamp,
            networth_config._networth_collection_identity_path(destination_segments, "holding"): timestamp,
        },
    }
    if with_location:
        location = asset_class_id if location_marker == "destination" else location_marker
        merge_meta["holdingLocations"] = {
            "snapshot-1": {
                "account-1": {
                    "holding-1": {"assetClassId": location, "timestamp": timestamp},
                }
            }
        }
    return _cfg(
        schemaVersion=1,
        snapshots=[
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
        _mergeMeta=merge_meta,
    )


def _live_holding_classes(config):
    return [
        asset_class["id"]
        for asset_class in config["snapshots"][0]["accounts"][0]["assetClasses"]
        if asset_class["holdings"]
    ]


def _holding_in_class(config, asset_class_id):
    asset_class = next(
        candidate
        for candidate in config["snapshots"][0]["accounts"][0]["assetClasses"]
        if candidate["id"] == asset_class_id
    )
    return asset_class["holdings"][0]


def _stamp_holding_field(config, asset_class_id, field, timestamp):
    snapshot_segments = [["snapshot", "snapshot-1"]]
    account_segments = networth_config._networth_entity_child_segments(snapshot_segments, "account", "account-1")
    class_segments = networth_config._networth_entity_child_segments(account_segments, "assetClass", asset_class_id)
    holding_path = networth_config._networth_entity_identity_path(
        networth_config._networth_entity_child_segments(class_segments, "holding", "holding-1")
    )
    config["_mergeMeta"].setdefault("entityFields", {}).setdefault(holding_path, {})[field] = timestamp
    return config


def _rename_holding_destination(config, previous_id, next_id):
    asset_class = next(
        asset_class
        for asset_class in config["snapshots"][0]["accounts"][0]["assetClasses"]
        if asset_class["id"] == previous_id
    )
    asset_class["id"] = next_id
    asset_class["name"] = next_id
    config["_mergeMeta"]["holdingLocations"]["snapshot-1"]["account-1"]["holding-1"]["assetClassId"] = next_id
    return config


def _rename_holding_identity(config, next_id):
    for asset_class in config["snapshots"][0]["accounts"][0]["assetClasses"]:
        for holding in asset_class["holdings"]:
            holding["id"] = next_id
    holdings = config["_mergeMeta"]["holdingLocations"]["snapshot-1"]["account-1"]
    holdings[next_id] = holdings.pop("holding-1")
    return config


def test_migrate_networth_assigns_deterministic_ids_before_merge():
    legacy = _cfg(
        snapshots=[
            {
                "date": "2026-01-31",
                "label": "31/01/2026",
                "totals": {"EUR": 10},
                "cashflows": [{"date": "2026-01-15", "amount": 10, "currency": "EUR"}],
                "accounts": [{"assetClasses": [{"holdings": [{"ticker": "SYN", "currency": "EUR"}]}]}],
            }
        ]
    )

    first = networth_config._migrate_networth_config(legacy)
    second = networth_config._migrate_networth_config(legacy)
    snapshot = first["snapshots"][0]
    account = snapshot["accounts"][0]
    asset_class = account["assetClasses"][0]

    assert snapshot["id"] == "legacy-snapshot:2026-01-31"
    assert snapshot["cashflows"][0]["id"] == "legacy-cashflow:legacy-snapshot:2026-01-31:0"
    assert account["id"] == "legacy-account:legacy-snapshot:2026-01-31:0"
    assert asset_class["id"] == "legacy-asset-class:legacy-account:legacy-snapshot:2026-01-31:0:0"
    assert asset_class["holdings"][0]["id"] == (
        "legacy-holding:legacy-asset-class:legacy-account:legacy-snapshot:2026-01-31:0:0:0"
    )
    assert second == first
    assert len(networth_config._merge_networth(first, second)["snapshots"]) == 1


def test_merge_networth_uses_delivery_order_for_unstamped_field_ties():
    current = config_store._with_config_meta(
        _cfg(snapshots=[_snapshot(label="newer", totals={"EUR": 200})]),
        {"deviceId": "device-a", "writtenAt": "2026-01-02T00:00:00.000Z", "version": 2},
    )
    stale = config_store._with_config_meta(
        _cfg(snapshots=[_snapshot(label="stale", totals={"EUR": 100})]),
        {"deviceId": "device-a", "writtenAt": "2026-01-01T00:00:00.000Z", "version": 1},
    )

    merged = networth_config._merge_networth(current, stale)

    assert merged["snapshots"][0]["label"] == "newer"
    assert merged["snapshots"][0]["totals"] == {"EUR": 200}
    assert merged["_meta"]["version"] == 2


def test_merge_networth_preserves_coupled_base_display_currency_identity():
    current = _cfg(
        baseCurrency="USD",
        displayCurrencies=["USD"],
        _mergeMeta={"topLevel": {"baseCurrency": "nwts:100", "displayCurrencies": "nwts:100"}},
    )
    incoming = _cfg(
        baseCurrency="EUR",
        displayCurrencies=["EUR"],
        _mergeMeta={"topLevel": {"baseCurrency": "nwts:50", "displayCurrencies": "nwts:200"}},
    )
    networth_config._validate_networth_config(current)
    networth_config._validate_networth_config(incoming)

    for merged in (
        networth_config._merge_networth(current, incoming),
        networth_config._merge_networth(incoming, current),
    ):
        assert merged["baseCurrency"] == "USD"
        assert merged["displayCurrencies"] == ["EUR", "USD"]
        networth_config._validate_networth_config(merged)


def test_merge_networth_converges_concurrent_cross_class_holding_moves():
    older = _holding_branch("class-b", "nwts:100")
    newer = _holding_branch("class-c", "nwts:101")

    for merged in (networth_config._merge_networth(older, newer), networth_config._merge_networth(newer, older)):
        assert _live_holding_classes(merged) == ["class-c"]
        assert merged["_mergeMeta"]["holdingLocations"]["snapshot-1"]["account-1"]["holding-1"] == {
            "assetClassId": "class-c",
            "timestamp": "nwts:101",
        }


def test_merge_networth_holding_location_ties_are_order_independent_and_delete_wins():
    left = _holding_branch("class-b", "nwts:100")
    right = _holding_branch("class-c", "nwts:100")
    deleted = _holding_branch("class-a", "nwts:100", location_marker=None)
    deleted["snapshots"][0]["accounts"][0]["assetClasses"][0]["holdings"] = []

    assert _live_holding_classes(networth_config._merge_networth(left, right)) == ["class-b"]
    assert _live_holding_classes(networth_config._merge_networth(right, left)) == ["class-b"]
    assert _live_holding_classes(networth_config._merge_networth(right, deleted)) == []
    assert _live_holding_classes(networth_config._merge_networth(deleted, right)) == []


def test_merge_networth_newer_location_can_return_to_a_tombstoned_class():
    moved_away = _holding_branch("class-b", "nwts:100")
    moved_back = _holding_branch("class-a", "nwts:200")
    tombstone_path = next(iter(moved_back["_mergeMeta"]["entityTombstones"]))
    moved_back["_mergeMeta"]["entityTombstones"][tombstone_path] = "nwts:100"

    assert _live_holding_classes(networth_config._merge_networth(moved_away, moved_back)) == ["class-a"]
    assert _live_holding_classes(networth_config._merge_networth(moved_back, moved_away)) == ["class-a"]


def test_merge_networth_preserves_newer_concurrent_holding_field_at_winning_destination():
    moved = _stamp_holding_field(_holding_branch("class-b", "nwts:200"), "class-b", "qty", "nwts:10")
    edited = _stamp_holding_field(_holding_branch("class-a", "nwts:100"), "class-a", "qty", "nwts:150")
    _holding_in_class(edited, "class-a")["qty"] = 5

    for merged in (networth_config._merge_networth(moved, edited), networth_config._merge_networth(edited, moved)):
        assert _live_holding_classes(merged) == ["class-b"]
        assert _holding_in_class(merged, "class-b")["qty"] == 5


def test_merge_networth_keeps_field_edited_as_part_of_winning_relocation():
    moved_and_edited = _stamp_holding_field(_holding_branch("class-b", "nwts:200"), "class-b", "qty", "nwts:200")
    _holding_in_class(moved_and_edited, "class-b")["qty"] = 8
    concurrent = _stamp_holding_field(_holding_branch("class-a", "nwts:100"), "class-a", "qty", "nwts:150")
    _holding_in_class(concurrent, "class-a")["qty"] = 5

    for merged in (
        networth_config._merge_networth(moved_and_edited, concurrent),
        networth_config._merge_networth(concurrent, moved_and_edited),
    ):
        assert _live_holding_classes(merged) == ["class-b"]
        assert _holding_in_class(merged, "class-b")["qty"] == 8


def test_merge_networth_holding_location_unicode_ties_match_frontend_code_point_order():
    private_use = _rename_holding_destination(_holding_branch("class-b", "nwts:100"), "class-b", "\ue000")
    astral = _rename_holding_destination(_holding_branch("class-c", "nwts:100"), "class-c", "😀")

    assert _live_holding_classes(networth_config._merge_networth(private_use, astral)) == ["\ue000"]
    assert _live_holding_classes(networth_config._merge_networth(astral, private_use)) == ["\ue000"]


def test_merge_networth_holding_locations_keep_prototype_like_ids_independent():
    older = _rename_holding_identity(_holding_branch("class-b", "nwts:100"), "__proto__")
    newer = _rename_holding_identity(_holding_branch("class-c", "nwts:101"), "__proto__")

    assert _live_holding_classes(networth_config._merge_networth(older, newer)) == ["class-c"]
    assert _live_holding_classes(networth_config._merge_networth(newer, older)) == ["class-c"]


def test_merge_networth_fails_closed_for_ambiguous_legacy_holding_moves():
    left = _holding_branch("class-b", "nwts:100", with_location=False)
    right = _holding_branch("class-c", "nwts:101", with_location=False)

    with pytest.raises(ValueError, match="legacy holding location is ambiguous"):
        networth_config._merge_networth(left, right)


def test_merge_networth_orders_every_authored_location_after_implicit_legacy_baseline():
    legacy = _holding_branch("class-b", "nwts:50", with_location=False)
    authored = _holding_branch("class-c", "nwts:100")

    assert _live_holding_classes(networth_config._merge_networth(legacy, authored)) == ["class-c"]
    assert _live_holding_classes(networth_config._merge_networth(authored, legacy)) == ["class-c"]


def test_validate_networth_accepts_legacy_location_shape_and_rejects_account_duplicate_ids():
    legacy = _holding_branch("class-b", "nwts:100", with_location=False)
    networth_config._validate_networth_config(legacy)

    duplicate = _holding_branch("class-b", "nwts:100", with_location=False)
    duplicate["snapshots"][0]["accounts"][0]["assetClasses"][2]["holdings"] = [
        duplicate["snapshots"][0]["accounts"][0]["assetClasses"][1]["holdings"][0].copy()
    ]
    with pytest.raises(ValueError, match="duplicate holding IDs"):
        networth_config._validate_networth_config(duplicate)

    inconsistent = _holding_branch("class-b", "nwts:100")
    inconsistent["_mergeMeta"]["holdingLocations"]["snapshot-1"]["account-1"]["holding-1"]["assetClassId"] = "class-c"
    with pytest.raises(ValueError, match="conflicts with holding location metadata"):
        networth_config._validate_networth_config(inconsistent)


def test_migrate_networth_rejects_deterministic_id_collision_with_tombstone():
    with pytest.raises(ValueError, match="snapshot identity collides"):
        networth_config._migrate_networth_config(
            _cfg(
                snapshots=[
                    {
                        "date": "2026-01-31",
                        "label": "31/01/2026",
                        "accounts": [],
                        "cashflows": [],
                    }
                ],
                snapshotTombstones={"legacy-snapshot:2026-01-31": "2026-02-01T00:00:00.000Z"},
            )
        )


@pytest.mark.parametrize(
    ("field", "value"),
    [("rebalanceMode", "other"), ("targetMode", "other")],
)
def test_validate_networth_rejects_unsupported_rebalance_enums(field, value):
    with pytest.raises(ValueError, match=field):
        networth_config._validate_networth_config(
            _cfg(snapshots=[_snapshot(accounts=[{"id": "account-1", field: value}])])
        )


@pytest.mark.parametrize(
    "quote",
    [
        {
            "rate": 1.2,
            "pair": "EUR/GBP",
            "targetCurrency": "USD",
            "requestedDate": "2099-01-31",
            "date": "2099-01-30",
        },
        {
            "rate": 1.2,
            "pair": "EUR/USD",
            "targetCurrency": "GBP",
            "requestedDate": "2099-01-31",
            "date": "2099-01-30",
        },
        {
            "rate": 1.2,
            "pair": "EUR/USD",
            "targetCurrency": "USD",
            "requestedDate": "2099-01-30",
            "date": "2099-01-30",
        },
        {
            "rate": 1.2,
            "pair": "EUR/USD",
            "targetCurrency": "USD",
            "requestedDate": "2099-01-31",
            "date": "2099-02-01",
        },
    ],
)
def test_validate_networth_rejects_contradictory_fx_provenance(quote):
    with pytest.raises(ValueError):
        networth_config._validate_networth_config(_cfg(snapshots=[_snapshot(fxRates={"EUR/USD": quote})]))


def test_validate_networth_rejects_structured_fx_without_observation_day():
    quote = {
        "rate": 1.2,
        "pair": "EUR/USD",
        "targetCurrency": "USD",
        "requestedDate": "2099-01-31",
    }
    with pytest.raises(ValueError, match="date is required"):
        networth_config._validate_networth_config(_cfg(snapshots=[_snapshot(fxRates={"EUR/USD": quote})]))

    cashflow_quote = {
        "rate": 0.9,
        "pair": "USD/EUR",
        "targetCurrency": "EUR",
        "requestedDate": "2099-01-15",
    }
    with pytest.raises(ValueError, match="date is required"):
        networth_config._validate_networth_config(
            _cfg(
                snapshots=[
                    _snapshot(
                        cashflows=[
                            {
                                "id": "cashflow-a",
                                "date": "2099-01-15",
                                "amount": 100,
                                "currency": "USD",
                                "fxRate": cashflow_quote,
                            }
                        ]
                    )
                ]
            )
        )


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"rebalanceThreshold": "12px"}, "rebalanceThreshold"),
        ({"rebalanceThreshold": -1}, "rebalanceThreshold"),
        ({"rebalanceThreshold": 51}, "rebalanceThreshold"),
        (
            {"snapshots": [_snapshot(accounts=[{"id": "account-1", "mode": "manul"}])]},
            "mode",
        ),
    ],
)
def test_validate_networth_rejects_noncanonical_mode_and_threshold(patch, message):
    with pytest.raises(ValueError, match=message):
        networth_config._validate_networth_config(_cfg(**patch))


def test_validate_networth_accepts_legacy_omitted_mode_and_threshold():
    networth_config._validate_networth_config(
        _cfg(snapshots=[_snapshot(accounts=[{"id": "account-1", "assetClasses": []}])])
    )


def test_merge_timestamp_domain_advances_beyond_legacy_iso_year():
    legacy_maximum = "9999-12-31T23:59:59.999Z"
    successor = f"nwts:{config_store._timestamp_value(legacy_maximum) + 1}"
    networth_config._require_merge_timestamp(successor, "timestamp")
    assert config_store._timestamp_value(successor) > config_store._timestamp_value(legacy_maximum)
    assert config_store._latest_timestamp(legacy_maximum, successor) == successor


def test_validate_networth_rejects_contradictory_snapshot_date_representations():
    with pytest.raises(ValueError, match="invalid date"):
        networth_config._validate_networth_config(
            _cfg(
                schemaVersion=1,
                snapshots=[
                    _snapshot(date="2026-02-28", label="31/01/2026"),
                ],
            )
        )


@pytest.mark.parametrize("amount", [None, True, "100"])
def test_validate_networth_rejects_non_numeric_required_cashflow_amount(amount):
    candidate = _cfg(
        snapshots=[
            _snapshot(
                cashflows=[
                    {
                        "id": "cashflow-a",
                        "date": "2099-01-15",
                        "amount": amount,
                        "currency": "EUR",
                    }
                ]
            )
        ]
    )

    with pytest.raises(ValueError, match=r"cashflows\[0\]\.amount must be a finite number"):
        networth_config._validate_networth_config(candidate)


@pytest.mark.parametrize("amount", [0, -25.5])
def test_validate_networth_accepts_finite_required_cashflow_amount(amount):
    candidate = _cfg(
        snapshots=[
            _snapshot(
                cashflows=[
                    {
                        "id": "cashflow-a",
                        "date": "2099-01-15",
                        "amount": amount,
                        "currency": "EUR",
                    }
                ]
            )
        ]
    )

    networth_config._validate_networth_config(candidate)


@pytest.mark.parametrize(
    ("candidate", "message"),
    [
        (_cfg(baseCurrency="EU"), "baseCurrency"),
        (_cfg(displayCurrencies=["EUR", "EUR"]), "displayCurrencies"),
        (_cfg(baseCurrency="JPY", displayCurrencies=["EUR"]), "displayCurrencies"),
        (_cfg(availableTags={}), "availableTags"),
        (
            _cfg(snapshots=[_snapshot(groupTags={"Joint": 42})]),
            "groupTags.Joint",
        ),
        (
            _cfg(snapshots=[_snapshot(categoryTags={"Joint::Broker": "Tag"})]),
            "categoryTags.Joint::Broker",
        ),
        (
            _cfg(snapshots=[_snapshot(categoryAssetClasses={"Joint::Broker": []})]),
            "categoryAssetClasses",
        ),
        (
            _cfg(groupTagWeights={"Joint": {"Alex": "0.5"}}),
            "groupTagWeights.Joint.Alex",
        ),
        (
            _cfg(_mergeMeta={"entityFields": {"snapshot:snap-x": []}}),
            "_mergeMeta.entityFields.snapshot:snap-x",
        ),
        (
            _cfg(snapshotTombstones={"snap-x": "not-a-timestamp"}),
            "snapshotTombstones.snap-x",
        ),
        (
            _cfg(snapshots=[_snapshot(accounts=[{"id": "account-1", "cashKnown": None}])]),
            "cashKnown",
        ),
        (
            _cfg(
                snapshots=[
                    _snapshot(
                        accounts=[
                            {
                                "id": "account-1",
                                "assetClasses": [
                                    {
                                        "id": "class-1",
                                        "holdings": [
                                            {
                                                "id": "holding-1",
                                                "ticker": "SYNTH",
                                                "currency": "EU",
                                                "currentValue": 100,
                                            }
                                        ],
                                    }
                                ],
                            }
                        ]
                    )
                ]
            ),
            "currency",
        ),
    ],
)
def test_validate_networth_rejects_malformed_currency_and_hierarchy_shapes(candidate, message):
    with pytest.raises(ValueError, match=message):
        networth_config._validate_networth_config(candidate)


def test_validate_networth_accepts_valid_dynamic_currency_and_legacy_omissions():
    networth_config._validate_networth_config(
        _cfg(
            baseCurrency="JPY",
            displayCurrencies=["JPY", "EUR"],
            snapshots=[
                _snapshot(
                    totals={"JPY": 100, "EUR": 1},
                    accounts=[
                        {
                            "id": "account-1",
                            "baseCurrency": "JPY",
                            "cashCurrency": "JPY",
                            "assetClasses": [
                                {
                                    "id": "class-1",
                                    "holdings": [
                                        {
                                            "id": "holding-1",
                                            "ticker": "SYNTH",
                                            "currency": "JPY",
                                            "currentValue": 100,
                                        }
                                    ],
                                }
                            ],
                        }
                    ],
                )
            ],
        )
    )


def test_merge_snapshot_preserves_disjoint_snapshot_map_entries():
    accounts = [
        {"id": "account-broker", "person": "Joint", "category": "Broker"},
        {"id": "account-savings", "person": "Joint", "category": "Savings"},
    ]
    current = _cfg(
        snapshots=[
            _snapshot(
                accounts=accounts,
                groupTagWeights={"Família": {"João": 0.6, "Sam": 0.4}},
                categoryAssetClasses={"Joint::Broker": "Stocks"},
                categoryTags={"Joint::Broker": ["Legacy"]},
            )
        ],
        _mergeMeta={
            "snapshots": {"snap-x": "2026-08-08T10:00:00.000Z"},
            "snapshotFields": {
                "snap-x": {
                    "groupTagWeights": "2026-08-08T10:00:00.000Z",
                    "categoryAssetClasses": "2026-08-08T13:00:00.000Z",
                    "categoryTags": "2026-08-08T10:00:00.000Z",
                }
            },
            "snapshotMapFields": {
                "snap-x": {
                    "groupTagWeights": {
                        '["Família","João"]': "2026-08-08T11:00:00.000Z",
                        '["Família","Sam"]': "2026-08-08T10:00:00.000Z",
                    },
                    "categoryAssetClasses": {
                        "Joint::Broker": "2026-08-08T10:00:00.000Z",
                    },
                    "categoryTags": {
                        "Joint::Broker": "2026-08-08T10:00:00.000Z",
                    },
                }
            },
        },
    )
    incoming = _cfg(
        snapshots=[
            _snapshot(
                accounts=accounts,
                groupTagWeights={"Família": {"João": 0.5, "Sam": 0.5}},
                categoryAssetClasses={
                    "Joint::Broker": "Stocks",
                    "Joint::Savings": "Cash",
                },
                categoryTags={},
            )
        ],
        _mergeMeta={
            "snapshots": {"snap-x": "2026-08-08T12:00:00.000Z"},
            "snapshotFields": {
                "snap-x": {
                    "groupTagWeights": "2026-08-08T12:00:00.000Z",
                    "categoryAssetClasses": "2026-08-08T12:00:00.000Z",
                    "categoryTags": "2026-08-08T12:00:00.000Z",
                }
            },
            "snapshotMapFields": {
                "snap-x": {
                    "groupTagWeights": {
                        '["Família","João"]': "2026-08-08T10:00:00.000Z",
                        '["Família","Sam"]': "2026-08-08T12:00:00.000Z",
                    },
                    "categoryAssetClasses": {
                        "Joint::Broker": "2026-08-08T10:00:00.000Z",
                        "Joint::Savings": "2026-08-08T12:00:00.000Z",
                    },
                    "categoryTags": {
                        "Joint::Broker": "2026-08-08T12:00:00.000Z",
                    },
                }
            },
        },
    )

    merged = networth_config._merge_networth(current, incoming)
    snapshot = merged["snapshots"][0]

    assert snapshot["groupTagWeights"] == {"Família": {"João": 0.6, "Sam": 0.5}}
    broker_key = networth_config._category_identity_key("Joint", "Broker")
    savings_key = networth_config._category_identity_key("Joint", "Savings")
    assert snapshot["categoryAssetClasses"] == {broker_key: "Stocks", savings_key: "Cash"}
    assert snapshot["categoryTags"] == {}
    assert merged["_mergeMeta"]["snapshotMapFields"]["snap-x"]["categoryAssetClasses"] == {
        broker_key: "2026-08-08T10:00:00.000Z",
        savings_key: "2026-08-08T12:00:00.000Z",
    }


def test_merge_networth_equal_stamped_absence_uses_delivery_order_in_both_orientations():
    category_key = networth_config._category_identity_key("Synthetic", "Broker")
    holding = {"id": "holding-1", "ticker": "SYN", "costBasis": 125}
    account = {
        "id": "account-1",
        "person": "Synthetic",
        "category": "Broker",
        "assetClasses": [
            {"id": "class-1", "name": "Equity", "holdings": [holding]},
        ],
    }
    holding_segments = networth_config._networth_entity_child_segments(
        networth_config._networth_entity_child_segments(
            networth_config._networth_entity_child_segments([["snapshot", "snap-x"]], "account", "account-1"),
            "assetClass",
            "class-1",
        ),
        "holding",
        "holding-1",
    )
    holding_path = networth_config._networth_entity_identity_path(holding_segments)
    timestamp = "nwts:100"
    merge_meta = {
        "groupTagWeights": {"Household": {"Owner": timestamp}},
        "entityFields": {holding_path: {"costBasis": timestamp}},
        "snapshotMapFields": {
            "snap-x": {"categoryAssetClasses": {category_key: timestamp}},
        },
    }
    present = _cfg(
        groupTagWeights={"Household": {"Owner": 0.4}},
        snapshots=[_snapshot(accounts=[account], categoryAssetClasses={category_key: "Equity"})],
        _mergeMeta=merge_meta,
    )
    cleared_account = config_store._json_clone(account)
    del cleared_account["assetClasses"][0]["holdings"][0]["costBasis"]
    cleared = _cfg(
        groupTagWeights={},
        snapshots=[_snapshot(accounts=[cleared_account], categoryAssetClasses={})],
        _mergeMeta=merge_meta,
    )
    older_delivery = {"deviceId": "same-device", "version": 7, "writtenAt": "2026-08-30T10:00:00.000Z"}
    newer_delivery = {"deviceId": "same-device", "version": 7, "writtenAt": "2026-08-30T10:00:00.001Z"}

    for merged in (
        networth_config._merge_networth(
            config_store._with_config_meta(present, older_delivery),
            config_store._with_config_meta(cleared, newer_delivery),
        ),
        networth_config._merge_networth(
            config_store._with_config_meta(cleared, newer_delivery),
            config_store._with_config_meta(present, older_delivery),
        ),
    ):
        merged_holding = merged["snapshots"][0]["accounts"][0]["assetClasses"][0]["holdings"][0]
        assert "costBasis" not in merged_holding
        assert merged["groupTagWeights"] == {}
        assert merged["snapshots"][0]["categoryAssetClasses"] == {}


def test_merge_networth_legacy_unstamped_absence_does_not_delete_present_map_entry():
    category_key = networth_config._category_identity_key("Synthetic", "Broker")
    timestamp = "nwts:100"
    present = _cfg(
        snapshots=[_snapshot(categoryAssetClasses={category_key: "Equity"})],
        _mergeMeta={"snapshotFields": {"snap-x": {"categoryAssetClasses": timestamp}}},
    )
    absent = _cfg(
        snapshots=[_snapshot(categoryAssetClasses={})],
        _mergeMeta={"snapshotFields": {"snap-x": {"categoryAssetClasses": timestamp}}},
    )

    merged = networth_config._merge_networth(
        config_store._with_config_meta(
            present,
            {"deviceId": "same-device", "version": 7, "writtenAt": "2026-08-30T10:00:00.000Z"},
        ),
        config_store._with_config_meta(
            absent,
            {"deviceId": "same-device", "version": 7, "writtenAt": "2026-08-30T10:00:00.001Z"},
        ),
    )

    assert merged["snapshots"][0]["categoryAssetClasses"] == {category_key: "Equity"}


def test_merge_networth_legacy_unstamped_absence_does_not_delete_present_entity_field():
    account = {
        "id": "account-1",
        "person": "Synthetic",
        "category": "Broker",
        "assetClasses": [
            {
                "id": "class-1",
                "name": "Equity",
                "holdings": [{"id": "holding-1", "ticker": "SYN", "costBasis": 125}],
            },
        ],
    }
    absent_account = config_store._json_clone(account)
    del absent_account["assetClasses"][0]["holdings"][0]["costBasis"]
    present = _cfg(
        snapshots=[_snapshot(accounts=[account])],
        _mergeMeta={"snapshotFields": {"snap-x": {"accounts": "nwts:100"}}},
    )
    absent = _cfg(
        snapshots=[_snapshot(accounts=[absent_account])],
        _mergeMeta={"snapshotFields": {"snap-x": {"accounts": "nwts:200"}}},
    )

    merged = networth_config._merge_networth(
        config_store._with_config_meta(
            present,
            {"deviceId": "same-device", "version": 7, "writtenAt": "2026-08-30T10:00:00.000Z"},
        ),
        config_store._with_config_meta(
            absent,
            {"deviceId": "same-device", "version": 7, "writtenAt": "2026-08-30T10:00:00.001Z"},
        ),
    )

    holding = merged["snapshots"][0]["accounts"][0]["assetClasses"][0]["holdings"][0]
    assert holding["costBasis"] == 125


def test_merge_networth_preserves_saved_snapshot_order_for_duplicate_delivery():
    snapshot_ids = [f"snap-{index:02d}" for index in range(16)]
    saved = _cfg(
        snapshots=[_snapshot(id=snapshot_id) for snapshot_id in snapshot_ids],
        snapshotTombstones={},
        _mergeMeta={
            "topLevel": {},
            "snapshots": {},
            "snapshotFields": {},
            "groupTagWeights": {},
        },
    )
    incoming = _cfg(
        snapshots=[_snapshot(id=snapshot_id) for snapshot_id in reversed(snapshot_ids)],
        snapshotTombstones={},
        _mergeMeta={
            "topLevel": {},
            "snapshots": {},
            "snapshotFields": {},
            "groupTagWeights": {},
        },
    )

    merged = networth_config._merge_networth(saved, incoming)

    assert [snapshot["id"] for snapshot in merged["snapshots"]] == snapshot_ids
    assert config_store._config_payloads_equal(networth_config._migrate_networth_config(saved), merged)


def test_merge_networth_prunes_zombie_snapshot_metadata_for_tombstones():
    merged = networth_config._merge_networth(
        _cfg(
            snapshots=[_snapshot(id="live")],
            snapshotTombstones={"snap-x": TOMBSTONE_TS},
            _mergeMeta={
                "snapshots": {"snap-x": ZOMBIE_META_TS, "live": ZOMBIE_META_TS},
                "snapshotFields": {
                    "snap-x": {"accounts": ZOMBIE_META_TS},
                    "live": {"accounts": ZOMBIE_META_TS},
                },
            },
        ),
        _cfg(),
    )

    assert "snap-x" not in merged["_mergeMeta"]["snapshots"]
    assert "snap-x" not in merged["_mergeMeta"]["snapshotFields"]
    assert merged["_mergeMeta"]["snapshots"]["live"] == ZOMBIE_META_TS
    assert merged["_mergeMeta"]["snapshotFields"]["live"]["accounts"] == ZOMBIE_META_TS


def test_merge_networth_keeps_tombstoned_snapshot_deleted_across_rounds():
    first = networth_config._merge_networth(
        _cfg(
            snapshotTombstones={"snap-x": TOMBSTONE_TS},
            _mergeMeta={
                "snapshots": {"snap-x": ZOMBIE_META_TS},
                "snapshotFields": {"snap-x": {"accounts": ZOMBIE_META_TS}},
            },
        ),
        _cfg(
            _mergeMeta={
                "snapshots": {"snap-x": ZOMBIE_META_TS},
                "snapshotFields": {"snap-x": {"accounts": ZOMBIE_META_TS}},
            },
        ),
    )

    assert "snap-x" not in {snapshot.get("id") for snapshot in first["snapshots"]}
    assert "snap-x" not in first["_mergeMeta"]["snapshots"]

    second = networth_config._merge_networth(
        first,
        _cfg(
            snapshots=[_snapshot(id="snap-x", last_modified_at=STALE_TS)],
            _mergeMeta={
                "snapshots": {"snap-x": ZOMBIE_META_TS},
                "snapshotFields": {"snap-x": {"accounts": ZOMBIE_META_TS}},
            },
        ),
    )

    assert "snap-x" not in {snapshot.get("id") for snapshot in second["snapshots"]}
    assert "snap-x" not in second["_mergeMeta"]["snapshots"]
    assert "snap-x" not in second["_mergeMeta"]["snapshotFields"]


def test_merge_networth_drops_tombstoned_snapshot_even_when_lma_is_newer():
    merged = networth_config._merge_networth(
        _cfg(
            snapshots=[_snapshot(id="snap-x", last_modified_at=NEWER_THAN_TOMBSTONE_TS)],
            snapshotTombstones={"snap-x": TOMBSTONE_TS},
            _mergeMeta={
                "snapshots": {"snap-x": NEWER_THAN_TOMBSTONE_TS},
                "snapshotFields": {"snap-x": {"accounts": NEWER_THAN_TOMBSTONE_TS}},
            },
        ),
        _cfg(
            snapshots=[_snapshot(id="snap-x", last_modified_at=NEWER_THAN_TOMBSTONE_TS)],
            snapshotTombstones={"snap-x": TOMBSTONE_TS},
            _mergeMeta={
                "snapshots": {"snap-x": NEWER_THAN_TOMBSTONE_TS},
                "snapshotFields": {"snap-x": {"accounts": NEWER_THAN_TOMBSTONE_TS}},
            },
        ),
    )

    assert "snap-x" not in {snapshot.get("id") for snapshot in merged["snapshots"]}
    assert merged["snapshotTombstones"]["snap-x"] == TOMBSTONE_TS
    assert "snap-x" not in merged["_mergeMeta"]["snapshots"]
    assert "snap-x" not in merged["_mergeMeta"]["snapshotFields"]


def test_merge_networth_preserves_disjoint_account_and_holding_edits():
    account_a = {
        "id": "acct-a",
        "name": "Alpha",
        "person": "Joint",
        "assetClasses": [
            {
                "id": "class-a",
                "name": "Equity",
                "holdings": [{"id": "holding-a", "ticker": "AAA", "currentValue": 100}],
            }
        ],
    }
    account_b = {"id": "acct-b", "name": "Beta", "person": "Joint", "assetClasses": []}
    current = _cfg(snapshots=[_snapshot(accounts=[account_a, account_b])])
    incoming = _cfg(snapshots=[_snapshot(accounts=[account_a, account_b])])
    current["snapshots"][0]["accounts"][0]["name"] = "Alpha edited"
    incoming["snapshots"][0]["accounts"][1]["name"] = "Beta edited"
    incoming["snapshots"][0]["accounts"][0]["assetClasses"][0]["holdings"][0]["currentValue"] = 125
    baseline = "1970-01-01T00:00:00.001Z"
    current["_mergeMeta"] = {
        "snapshotFields": {"snap-x": {"accounts": "2099-01-02T00:00:00.000Z"}},
        "entityFields": {
            "snapshot:snap-x/account:acct-a": {"name": "2099-01-02T00:00:00.000Z", "person": baseline},
            "snapshot:snap-x/account:acct-b": {"name": baseline, "person": baseline},
            "snapshot:snap-x/account:acct-a/assetClass:class-a": {"name": baseline},
            "snapshot:snap-x/account:acct-a/assetClass:class-a/holding:holding-a": {
                "ticker": baseline,
                "currentValue": baseline,
            },
        },
    }
    incoming["_mergeMeta"] = {
        "snapshotFields": {"snap-x": {"accounts": "2099-01-03T00:00:00.000Z"}},
        "entityFields": {
            "snapshot:snap-x/account:acct-a": {"name": baseline, "person": baseline},
            "snapshot:snap-x/account:acct-b": {"name": "2099-01-03T00:00:00.000Z", "person": baseline},
            "snapshot:snap-x/account:acct-a/assetClass:class-a": {"name": baseline},
            "snapshot:snap-x/account:acct-a/assetClass:class-a/holding:holding-a": {
                "ticker": baseline,
                "currentValue": "2099-01-03T00:00:00.000Z",
            },
        },
    }

    merged = networth_config._merge_networth(current, incoming)
    accounts = {account["id"]: account for account in merged["snapshots"][0]["accounts"]}

    assert accounts["acct-a"]["name"] == "Alpha edited"
    assert accounts["acct-b"]["name"] == "Beta edited"
    assert accounts["acct-a"]["assetClasses"][0]["holdings"][0]["currentValue"] == 125


def test_merge_networth_cashflow_tombstone_strictly_prevents_resurrection():
    stale_cashflow = {"id": "cashflow-a", "date": "2099-01-15", "amount": 100, "currency": "EUR"}
    path = networth_config._networth_entity_identity_path([["snapshot", "snap-x"], ["cashflow", "cashflow-a"]])
    current = _cfg(
        snapshots=[_snapshot(cashflows=[])],
        _mergeMeta={"entityTombstones": {path: "2099-01-03T00:00:00.000Z"}},
    )
    incoming = _cfg(
        snapshots=[_snapshot(cashflows=[stale_cashflow])],
        _mergeMeta={"entityFields": {path: {"amount": "2099-01-04T00:00:00.000Z"}}},
    )

    merged = networth_config._merge_networth(current, incoming)

    assert merged["snapshots"][0]["cashflows"] == []
    assert merged["_mergeMeta"]["entityTombstones"][path] == "2099-01-03T00:00:00.000Z"


def test_merge_networth_uses_injective_typed_entity_paths_and_rejects_legacy_aliases():
    snapshot_segments = [["snapshot", "snap-x"]]
    deleted_segments = networth_config._networth_entity_child_segments(snapshot_segments, "account", "x/assetClass:y")
    sibling_class_segments = networth_config._networth_entity_child_segments(
        networth_config._networth_entity_child_segments(snapshot_segments, "account", "x"),
        "assetClass",
        "y",
    )
    deleted_path = networth_config._networth_entity_identity_path(deleted_segments)
    sibling_path = networth_config._networth_entity_identity_path(sibling_class_segments)
    legacy_path = networth_config._legacy_networth_entity_path(deleted_segments)
    assert deleted_path != sibling_path
    assert legacy_path == networth_config._legacy_networth_entity_path(sibling_class_segments)

    sibling_account = {
        "id": "x",
        "person": "Synthetic",
        "category": "Broker",
        "assetClasses": [
            {
                "id": "y",
                "name": "Stocks",
                "holdings": [
                    {
                        "id": "h",
                        "ticker": "SYN",
                        "currency": "EUR",
                        "currentValue": 100,
                    }
                ],
            }
        ],
    }
    deleted_account = {
        "id": "x/assetClass:y",
        "mode": "manual",
        "person": "Synthetic",
        "category": "Debt",
        "EUR": 50,
        "assetClasses": [],
    }
    current = _cfg(
        snapshots=[_snapshot(accounts=[sibling_account])],
        _mergeMeta={"entityTombstones": {deleted_path: "nwts:20"}},
    )
    stale = _cfg(
        snapshots=[_snapshot(accounts=[deleted_account, sibling_account])],
        _mergeMeta={"entityFields": {deleted_path: {"EUR": "nwts:10"}}},
    )

    merged = networth_config._merge_networth(current, stale)
    assert [account["id"] for account in merged["snapshots"][0]["accounts"]] == ["x"]
    assert merged["snapshots"][0]["accounts"][0]["assetClasses"][0]["id"] == "y"
    assert merged["snapshots"][0]["accounts"][0]["assetClasses"][0]["holdings"][0]["id"] == "h"

    ambiguous = _cfg(
        snapshots=[_snapshot(accounts=[sibling_account])],
        _mergeMeta={"entityTombstones": {legacy_path: "nwts:20"}},
    )
    with pytest.raises(ValueError, match="ambiguous legacy identity"):
        networth_config._merge_networth(ambiguous, stale)

    one_visible_candidate = _cfg(
        snapshots=[_snapshot(accounts=[sibling_account])],
        _mergeMeta={"entityTombstones": {legacy_path: "nwts:20"}},
    )
    same_live_tree = _cfg(snapshots=[_snapshot(accounts=[sibling_account])])
    with pytest.raises(ValueError, match="ambiguous legacy identity"):
        networth_config._merge_networth(one_visible_candidate, same_live_tree)


def test_validate_networth_rejects_impossible_cashflow_dates():
    invalid_date = "2099-02-29"
    with pytest.raises(ValueError, match="ISO calendar date"):
        networth_config._validate_networth_config(
            _cfg(
                schemaVersion=1,
                snapshots=[
                    _snapshot(
                        cashflows=[
                            {
                                "id": "cashflow-a",
                                "date": invalid_date,
                                "amount": 100,
                                "currency": "EUR",
                            }
                        ]
                    )
                ],
            )
        )


def test_networth_migration_runs_on_raw_legacy_ownership_and_single_sided_dates():
    migrated = networth_config._migrate_networth_config(
        _cfg(
            groupTagWeights={},
            groupSplits={"Joint": {"Alex": 0.5, "Partner": 0.5}},
            snapshots=[
                _snapshot(
                    date=None,
                    accounts=[
                        {
                            "id": "account-a",
                            "person": "Joint",
                            "category": "Broker",
                            "assetClasses": [],
                        }
                    ],
                    groupTags={},
                    categoryTags={"Joint::Broker": ["Growth"]},
                )
            ],
        )
    )

    snapshot = migrated["snapshots"][0]
    assert migrated["groupTagWeights"] == {"Joint": {"Alex": 0.5, "Partner": 0.5}}
    assert "groupSplits" not in migrated
    assert snapshot["date"] == "2099-01-31"
    assert snapshot["label"] == "31/01/2099"
    assert snapshot["groupTags"]["Joint"] == ["Alex", "Partner"]
    assert snapshot["categoryTags"] == {networth_config._category_identity_key("Joint", "Broker"): ["Growth"]}


def test_networth_migration_rejects_ambiguous_legacy_category_identity():
    with pytest.raises(ValueError, match="ambiguous legacy key"):
        networth_config._migrate_networth_config(
            _cfg(
                snapshots=[
                    _snapshot(
                        accounts=[
                            {"id": "a", "person": "A", "category": "B::C", "assetClasses": []},
                            {"id": "b", "person": "A::B", "category": "C", "assetClasses": []},
                        ],
                        categoryTags={"A::B::C": ["Growth"]},
                    )
                ]
            )
        )


def test_validate_networth_rejects_aggregate_ownership_above_one():
    with pytest.raises(ValueError, match="total at most 1"):
        networth_config._validate_networth_config(
            _cfg(
                schemaVersion=1,
                groupTagWeights={"Joint": {"Alex": 0.7, "Partner": 0.7}},
            )
        )


def test_networth_merge_canonicalizes_and_removes_legacy_group_splits():
    current = _cfg(groupTagWeights={}, groupSplits={"Joint": {"Alex": 0.5}})
    incoming = _cfg(groupTagWeights={"Joint": {"Alex": 0.5}})

    merged = networth_config._merge_networth(current, incoming)

    assert merged["groupTagWeights"] == {"Joint": {"Alex": 0.5}}
    assert "groupSplits" not in merged
