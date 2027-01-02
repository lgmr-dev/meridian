import hashlib
import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pandas as pd
import pytest

import server.features.stock_selection.stock_screening as stock_screening
import server.stock_selection_contract as stock_selection_contract
from server.features.stock_selection.stock_screening import (
    FIIMarketParams,
    ScreeningEngine,
    TickerData,
    _valid_auxiliary_observation,
    _write_cache,
    validate_quality_result_dict,
)
from server.platform.market_data.downloads import _write_ticker_manifest, download_ticker
from server.platform.market_data.provider import ProviderUnavailable, SourceInvalid, SourceUnavailable
from server.plugins import contract
from server.plugins.errors import PluginCrashed
from server.plugins.market_adapter import _SHARADAR_IDENTITY_KEYS, STATEMENT_LABELS
from server.stock_selection_contract import FII_OBSERVATION_MAX_AGE
from tests.market_fixture import (
    FII_BINDING,
    FII_PLUGIN,
    PLUGIN,
    MarketFixture,
    fiscal_year_end,
    fund_answer,
    fund_fixture,
    fund_meta,
    problem,
    stock_meta,
)

ROOT = Path(__file__).resolve().parents[1]
REIT_META = {"sector": "Real Estate", "sicindustry": "Real Estate Investment Trusts"}
FINANCIAL_META = {"sector": "Financial Services", "sicindustry": "National Commercial Banks"}


def _fault_at(call: int, code: str = "source_invalid"):
    return lambda number, _operation, _body: problem(code) if number == call else None


def _rehashed(answer: dict) -> dict:
    data = {key: value for key, value in answer.items() if key not in {"provenance", "observations"}}
    canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()
    answer["provenance"]["sha256"] = hashlib.sha256(canonical).hexdigest()
    return answer


def _serving(answer: dict, *, rehash: bool = True):
    if rehash and re.fullmatch(r"[0-9a-f]{64}", str(answer["provenance"].get("sha256"))):
        data = {key: value for key, value in answer.items() if key not in {"provenance", "observations"}}
        canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()
        answer["provenance"]["sha256"] = hashlib.sha256(canonical).hexdigest()
    provider = MarketFixture(plugin=PLUGIN).provider()
    provider._host = type("Host", (), {"call": staticmethod(lambda *_args, **_kwargs: answer)})()
    return provider


def _other_dimension(observation: dict) -> None:
    observation["identity"] = observation["identity"].replace("MRY", "ARQ")


def _aged(rows: list[dict], years: int) -> list[dict]:
    return [{**row, "reportperiod": fiscal_year_end(years + index)} for index, row in enumerate(rows)]


def _screening_files(data_dir: Path) -> list[Path]:
    return sorted((data_dir / "cache" / "screening").rglob("*.json"))


def _screen(market: MarketFixture, data_dir: Path, ticker: str) -> dict:
    engine = ScreeningEngine(str(data_dir), sma_periods=3, data_source="sharadar", provider=market.provider())
    return engine.run([ticker], force_refresh=True)["results"][0]


@pytest.mark.parametrize(
    ("operation", "read"),
    [
        ("statements", lambda provider: provider.statements("SYNA", "income")),
        ("dividends", lambda provider: provider.dividends("SYNA")),
        ("info", lambda provider: provider.info("SYNA", beta=False)),
        ("validate", lambda provider: provider.validate("SYNA")),
        ("prices", lambda provider: provider.prices("SYNA", "2020-01-01", force_refresh=False)),
    ],
)
def test_a_source_invalid_problem_raises_for_each_operation(market_fixture, operation, read):
    market = market_fixture(
        ["SYNA"], fault=lambda _number, name, _body: problem("source_invalid") if name == operation else None
    )

    with pytest.raises(SourceInvalid) as raised:
        read(market.provider())

    assert raised.value.operation == contract.operation_path(operation)


@pytest.mark.parametrize(
    ("read", "outage"),
    [
        (lambda provider: provider.statements("SYNA", "balance"), pd.DataFrame()),
        (lambda provider: provider.dividends("SYNA"), pd.Series(dtype=float)),
        (lambda provider: provider.info("SYNA", beta=True), {}),
        (lambda provider: provider.validate("SYNA"), {"valid": False, "name": None}),
    ],
)
def test_a_source_unavailable_problem_keeps_the_outage_result_of_each_operation(market_fixture, read, outage):
    market = market_fixture(["SYNA"], fault=lambda *_args: problem("source_unavailable", 503))

    result = read(market.provider())

    if isinstance(outage, (pd.DataFrame, pd.Series)):
        assert result.empty
    else:
        assert result == outage


def test_a_plugin_transport_failure_is_unavailable_and_never_an_empty_answer(market_fixture):
    market = market_fixture(["SYNA"], fault=lambda *_args: PluginCrashed("synthetic"))

    with pytest.raises(ProviderUnavailable):
        market.provider().statements("SYNA", "income")


@pytest.mark.parametrize(
    "malform",
    [
        lambda answer: answer["table"]["rows"][0].__setitem__(1, "1e5"),
        lambda answer: answer["table"]["columns"].pop(),
        lambda answer: answer["provenance"].pop("sha256"),
        lambda answer: answer["provenance"]["provider_plugin"].__setitem__("version", "9.9.9"),
        lambda answer: answer["observations"][0].__setitem__("identity", "not json"),
        lambda answer: answer.pop("observations"),
        lambda answer: answer["table"]["rows"][0].__setitem__(1, "9" * 400),
        lambda answer: answer["table"]["rows"][0].__setitem__(0, "2025-99-99"),
        lambda answer: (
            answer["table"]["columns"][0].__setitem__("nullable", True),
            answer["table"]["rows"][0].__setitem__(0, None),
        ),
        lambda answer: answer["provenance"].__setitem__("sha256", "not-a-hash"),
        lambda answer: answer["provenance"].__setitem__("retrieved_at", "yesterday"),
        lambda answer: answer["provenance"].__setitem__("retrieved_at", "2026-13-45T25:61:61Z"),
        lambda answer: answer["observations"][0].__setitem__(
            "identity", answer["observations"][0]["identity"].replace('"ticker":"SYNA"', '"ticker":["SYNA"]')
        ),
        lambda answer: answer["table"]["rows"].__setitem__(1, list(answer["table"]["rows"][0])),
        lambda answer: answer["table"]["rows"].reverse(),
        lambda answer: answer["observations"].append(dict(answer["observations"][0], sha256="1" * 64)),
    ],
    ids=[
        "exponent-decimal",
        "missing-column",
        "provenance-keys",
        "other-plugin-version",
        "identity",
        "observations",
        "overflow-decimal",
        "impossible-date",
        "declared-nullable-date",
        "provenance-hash",
        "provenance-time",
        "impossible-provenance-time",
        "identity-ticker-is-a-list",
        "duplicate-period",
        "periods-out-of-order",
        "repeated-observation-identity",
    ],
)
def test_a_malformed_plugin_success_body_is_source_invalid_with_the_operation_path(market_fixture, malform):
    market = market_fixture(["SYNA"])
    answer = market._statements({"ticker": "SYNA", "kind": "income"})
    malform(answer)
    provider = _serving(answer)

    with pytest.raises(SourceInvalid) as raised:
        provider.statements("SYNA", "income")

    assert raised.value.operation == "/v1/statements"


@pytest.mark.parametrize(
    ("operation", "body", "read"),
    [
        ("info", {"ticker": "SYNA", "beta": False}, lambda provider: provider.info("SYNA", beta=False)),
        ("fund_fundamentals", {"ticker": "HGLG11.SA"}, lambda provider: provider.fund_fundamentals("HGLG11.SA")),
    ],
)
def test_an_overflow_decimal_or_an_impossible_time_outside_a_table_is_source_invalid(
    market_fixture, operation, body, read
):
    market = market_fixture(["SYNA"])
    market.funds["HGLG11.SA"] = fund_answer("HGLG11.SA", attempted_at="2025-13-40T00:00:00Z")
    answer = getattr(market, f"_{operation}")(body)
    if operation == "info":
        answer["info"]["marketCap"] = "9" * 400
    provider = _serving(answer)

    with pytest.raises(SourceInvalid):
        read(provider)


@pytest.mark.parametrize("volume", ["9" * 30, "-" + "9" * 30, "0" * 5000])
def test_a_volume_outside_the_integer_range_is_source_invalid(market_fixture, volume):
    market = market_fixture(["SYNA"])
    answer = market._prices({"ticker": "SYNA", "start": "2026-01-01"})
    answer["table"]["rows"][0][6] = volume
    provider = _serving(answer)

    with pytest.raises(SourceInvalid):
        provider.prices("SYNA", "2026-01-01", force_refresh=False)


@pytest.mark.parametrize("column", [0, 4, 5], ids=["Date", "Close", "Adj Close"])
def test_a_price_column_that_the_contract_requires_cannot_be_declared_nullable(market_fixture, column):
    market = market_fixture(["SYNA"])
    answer = market._prices({"ticker": "SYNA", "start": "2026-01-01"})
    answer["table"]["columns"][column]["nullable"] = True
    answer["table"]["rows"][0][column] = None
    provider = _serving(answer)

    with pytest.raises(SourceInvalid):
        provider.prices("SYNA", "2026-01-01", force_refresh=False)


def test_an_answer_that_differs_from_its_provenance_hash_is_source_invalid(market_fixture):
    market = market_fixture(["SYNA"])
    answer = market._statements({"ticker": "SYNA", "kind": "income"})
    answer["table"]["rows"][0][1] = "1"

    with pytest.raises(SourceInvalid):
        _serving(answer, rehash=False).statements("SYNA", "income")


def test_a_partial_info_answer_is_valid_and_drops_missing_fields(market_fixture):
    market = market_fixture(["SYNA"])

    info = market.provider().info("SYNA", beta=False)

    assert "beta" not in info and "is_etf" not in info
    assert info["quoteType"] == "EQUITY"
    assert isinstance(info["marketCap"], float)


def test_sharadar_share_data_needs_the_sf1_observation_of_the_requested_ticker(market_fixture):
    market = market_fixture(["SYNA"])
    answer = market._info({"ticker": "SYNA", "beta": True})
    answer["observations"] = [
        entry for entry in answer["observations"] if json.loads(entry["identity"])["table"] != "SF1"
    ]

    with pytest.raises(SourceInvalid):
        _serving(answer).info("SYNA", beta=True)
    answer["observations"].append(market._observation("SF1", "SPY", dimension="MRY"))
    with pytest.raises(SourceInvalid):
        _serving(answer).info("SYNA", beta=True)


def test_the_info_answer_of_an_unknown_sharadar_ticker_needs_no_sf1_observation(market_fixture):
    assert market_fixture([]).provider().info("XXXX11.SA", beta=False)["quoteType"] == "EQUITY"


def test_the_adapter_and_the_result_check_require_the_same_sharadar_identity_keys(market_fixture):
    values = {"provider": "sharadar", "ticker": "SYNA", "dimension": "MRY", "start": "2021-01-01"}
    market = market_fixture([])

    for table, keys in _SHARADAR_IDENTITY_KEYS.items():
        entry = market._observation(table, "SYNA")
        for changed in [set(), *({key} for key in {*values, "table"})]:
            identity = {key: {**values, "table": table}[key] for key in keys ^ changed}
            accepted = stock_selection_contract.sharadar_source_observation({**entry, "identity": identity}) is not None
            assert accepted == (not changed), (table, changed)


def test_the_statement_labels_equal_the_contract_labels():
    document = json.loads((ROOT / "contracts/market-data/v1/openapi.json").read_text(encoding="utf-8"))
    labels = document["components"]["schemas"]["StatementLabels"]["properties"]

    assert {kind: tuple(value["const"]) for kind, value in labels.items()} == STATEMENT_LABELS


def test_the_market_data_revision_is_the_frozen_revision():
    pinned = "68a138cae2e4d343007a45757e93c7ee2b5796834b2fd72f1e6ccf7f0666a4d8"
    text = b"".join(
        (ROOT / "contracts" / name).read_bytes().replace(b"\r\n", b"\n")
        for name in ("plugin-runtime/v1/openapi.json", "market-data/v1/openapi.json")
    )

    assert contract.FAMILY_CONTRACTS["market-data"].revision == pinned
    assert hashlib.sha256(text).hexdigest() == pinned


@pytest.mark.parametrize(
    ("meta", "fault", "screening_raises"),
    [
        (stock_meta("SYNA", currency=None), None, True),
        (None, None, True),
        (stock_meta("SYNA"), lambda _number, name, _body: problem("source_unavailable", 503), False),
    ],
    ids=["no-currency", "unknown-ticker", "tickers-query-fails"],
)
def test_prices_without_a_valid_tickers_row_never_fall_back(tmp_path, meta, fault, screening_raises):
    market = MarketFixture(meta={} if meta is None else {"SYNA": meta}, fault=fault)
    provider = market.provider()

    with pytest.raises((SourceInvalid, SourceUnavailable)):
        download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=provider)
    ticker = TickerData("SYNA", source="sharadar", provider=provider)
    if screening_raises:
        with pytest.raises(SourceInvalid):
            ticker.history(period="5d")
    else:
        assert ticker.history(period="5d").empty
    assert not list((tmp_path / "cache").rglob("*.csv"))


def test_a_valid_zero_row_price_answer_raises_in_the_engine_and_is_empty_in_screening(tmp_path):
    market = MarketFixture(meta={"SYNA": stock_meta("SYNA")}, prices=lambda _ticker, _start: [])

    with pytest.raises(ValueError, match="no price data"):
        download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=market.provider())
    assert TickerData("SYNA", source="sharadar", provider=market.provider()).history(period="5d").empty


def test_a_zero_row_price_answer_after_a_metadata_outage_is_an_empty_history():
    market = MarketFixture(
        meta={"SYNA": stock_meta("SYNA")},
        prices=lambda _ticker, _start: [],
        fault=lambda _number, operation, _body: problem("source_unavailable", 503) if operation == "info" else None,
    )

    assert TickerData("SYNA", source="sharadar", provider=market.provider()).history(period="5d").empty


def test_a_zero_row_price_answer_with_a_text_provenance_identity_is_an_empty_table():
    market = MarketFixture(meta={"SYNA": stock_meta("SYNA")}, prices=lambda _ticker, _start: [])
    answer = market._prices({"ticker": "SYNA", "start": "2026-01-01"})
    answer["provenance"]["identity"] = "SHARADAR/SEP SYNA"

    assert _serving(answer).prices("SYNA", "2026-01-01", force_refresh=False).frame.empty


def test_a_named_sharadar_delisting_needs_its_tickers_observation(market_fixture):
    market = market_fixture(["SYNA"])
    answer = market._validate({"ticker": "SYNA"})
    answer.update(valid=False, name="Synthetic Delisted Co")
    answer["observations"] = []

    with pytest.raises(SourceInvalid):
        _serving(answer).validate("SYNA")


@pytest.mark.parametrize(
    ("failure", "status"),
    [("unsupported", 503), ("invalid-ticker", 422)],
)
def test_a_plugin_refusal_keeps_a_documented_status(market_fixture, failure, status):
    from server.plugins.errors import UnsupportedOperation

    refusal = UnsupportedOperation("validate") if failure == "unsupported" else problem("invalid_ticker", 422)
    market = market_fixture(["SYNA"], fault=lambda *_args: refusal)

    with pytest.raises(ProviderUnavailable) as raised:
        market.provider().validate("SYNA")

    assert raised.value.status_code == status


def test_an_empty_validate_name_is_source_invalid(market_fixture):
    market = market_fixture(["SYNA"])
    answer = market._validate({"ticker": "SYNA"})
    answer["name"] = ""

    with pytest.raises(SourceInvalid):
        _serving(answer).validate("SYNA")


def test_a_plugin_that_crashes_again_on_restart_gives_502(market_fixture):
    from server.plugins.errors import PluginUnavailable

    provider = market_fixture(["SYNA"]).provider()

    def crashed(*_args, **_kwargs):
        raise PluginUnavailable("crashed", "no ready line")

    provider._host = type("Host", (), {"call": staticmethod(crashed)})()

    with pytest.raises(ProviderUnavailable) as raised:
        provider.validate("SYNA")

    assert (raised.value.code, raised.value.status_code) == ("crashed", 502)


@pytest.mark.parametrize("kept", ["none", "statements-only"])
def test_a_valid_sharadar_ticker_needs_its_tickers_observation(market_fixture, kept):
    market = market_fixture(["SYNA"])
    answer = market._validate({"ticker": "SYNA"})
    answer["observations"] = [] if kept == "none" else [market._observation("SF1", "SYNA", dimension="MRY")]

    with pytest.raises(SourceInvalid):
        _serving(answer).validate("SYNA")


def test_a_rejected_price_answer_keeps_the_published_artifacts(tmp_path, market_fixture):
    market = market_fixture(["SYNA"])
    path = download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=market.provider())
    published = {item: item.read_bytes() for item in Path(path).parent.iterdir()}
    stale = (datetime.now() - timedelta(days=60)).timestamp()
    import os

    os.utime(path, (stale, stale))
    market.fault = lambda *_args: problem("source_invalid")

    with pytest.raises(SourceInvalid):
        download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=market.provider())

    assert {item: item.read_bytes() for item in Path(path).parent.iterdir()} == published


def test_the_engine_download_publishes_the_plugin_identity_and_the_csv_column_order(tmp_path, market_fixture):
    market = market_fixture(["SYNA"])

    path = download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=market.provider())

    manifest = json.loads(Path(f"{path}.manifest.json").read_text(encoding="utf-8"))
    assert manifest["provider_plugin"] == PLUGIN
    assert Path(path).read_text(encoding="utf-8").splitlines()[0] == "Date,Open,High,Low,Volume,Close,Adj Close"
    assert [body["force_refresh"] for operation, body in market.calls if operation == "prices"] == [True]


def test_a_cached_csv_of_another_plugin_version_is_downloaded_again_but_a_snapshot_reads_it(tmp_path, market_fixture):
    from server.features.strategy.provenance import _copy_verified_ticker_pair

    market = market_fixture(["SYNA"])
    path = download_ticker("SYNA", str(tmp_path / "data"), data_source="sharadar", provider=market.provider())
    updated = market_fixture(["SYNA"], plugin={**PLUGIN, "version": "1.0.1"})
    snapshot = tmp_path / "snapshot"
    snapshot.mkdir()

    _copy_verified_ticker_pair(
        tmp_path / "data", snapshot, Path(path), ticker="SYNA", data_source="sharadar", allow_missing=False
    )
    download_ticker("SYNA", str(tmp_path / "data"), data_source="sharadar", provider=market.provider())
    download_ticker("SYNA", str(tmp_path / "data"), data_source="sharadar", provider=updated.provider())

    assert (snapshot / "cache" / "sharadar" / "SYNA.csv").read_bytes() == Path(path).read_bytes()
    assert market.operations().count("prices") == 1
    assert updated.operations() == ["prices"]
    manifest = json.loads(Path(f"{path}.manifest.json").read_text(encoding="utf-8"))
    assert manifest["provider_plugin"]["version"] == "1.0.1"


def test_a_ticker_manifest_without_the_plugin_identity_still_loads(tmp_path):
    from server.platform.market_data.downloads import _read_ticker_manifest

    path = tmp_path / "SYNA.csv"
    path.write_text("Date,Close,Adj Close\n2024-01-31,1,1\n", encoding="utf-8")
    _write_ticker_manifest(str(path), "SYNA", "sharadar", "1990-01-01", "USD")

    assert "provider_plugin" not in _read_ticker_manifest(str(path), "SYNA", "sharadar")


def test_a_year_one_beta_observation_time_gives_one_valuation_error_row(tmp_path, market_fixture, monkeypatch):
    from server.features.stock_selection.valuation import MarketData, ValuationConfig, ValuationEngine

    market = market_fixture(["SYNA", "SYNB"])
    observation = market._observation

    def year_one_for_synb_beta(table_name, ticker, **query):
        value = observation(table_name, ticker, **query)
        if ticker == "SPY" and table_name == "SFP":
            value["source_fetched_at"] = "0001-01-01T00:00:00Z"
        return value

    info = market._info

    def beta_of_synb_only(body):
        if body["ticker"] != "SYNB":
            return info(body)
        market._observation = year_one_for_synb_beta
        try:
            return info(body)
        finally:
            market._observation = observation

    market._info = beta_of_synb_only
    monkeypatch.setattr(
        "server.features.stock_selection.valuation.fetch_market_data",
        lambda *_args, **_kwargs: MarketData(
            us_risk_free_rate=0.04, us_erp=0.05, fetched_at=datetime.now(UTC).isoformat()
        ),
    )
    engine = ValuationEngine(str(tmp_path), data_source="sharadar", provider=market.provider(max_age_hours=24))

    rows = {row["ticker"]: row for row in engine.run(ValuationConfig(tickers=["SYNA", "SYNB"]))["results"]}

    assert (rows["SYNA"]["error"], rows["SYNB"]["error"] is not None) == (None, True)


def test_statements_bound_to_the_metadata_observation_give_one_error_row(tmp_path, market_fixture, monkeypatch):
    from server.features.stock_selection.valuation import MarketData, ValuationConfig, ValuationEngine

    market = market_fixture(["SYNA", "SYNB"])
    statements = market._statements

    def bound_to_metadata(body):
        answer = statements(body)
        if body["ticker"] == "SYNB":
            answer["observations"] = [market._observation("TICKERS", "SYNB")]
        return answer

    market._statements = bound_to_metadata
    monkeypatch.setattr(
        "server.features.stock_selection.valuation.fetch_market_data",
        lambda *_args, **_kwargs: MarketData(
            us_risk_free_rate=0.04, us_erp=0.05, fetched_at=datetime.now(UTC).isoformat()
        ),
    )
    screening = ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=market.provider())
    valuation = ValuationEngine(str(tmp_path), data_source="sharadar", provider=market.provider(max_age_hours=24))

    screened = {row["ticker"]: row for row in screening.run(["SYNA", "SYNB"], force_refresh=True)["results"]}
    valued = {row["ticker"]: row for row in valuation.run(ValuationConfig(tickers=["SYNA", "SYNB"]))["results"]}

    assert (screened["SYNA"]["error"], screened["SYNB"]["error"] is not None) == (None, True)
    assert (valued["SYNA"]["error"], valued["SYNB"]["error"] is not None) == (None, True)
    assert [path.stem for path in _screening_files(tmp_path)] == ["SYNA"]


@pytest.mark.parametrize(
    "meta",
    [stock_meta("SYNA"), stock_meta("SYNA", **REIT_META), stock_meta("SYNA", **FINANCIAL_META), fund_meta("SYNA")],
    ids=["stock", "reit", "financial", "etf"],
)
def test_source_invalid_at_each_provider_call_of_a_row_gives_an_error_row_and_no_cache_entry(
    tmp_path, market_fixture, meta
):
    clean = market_fixture(["SYNA"])
    clean.meta["SYNA"] = meta
    row = _screen(clean, tmp_path / "clean", "SYNA")
    assert row["error"] is None
    calls = len(clean.calls)
    assert calls >= 2

    for call in range(1, calls + 1):
        market = market_fixture(["SYNA"], fault=_fault_at(call))
        market.meta["SYNA"] = meta
        data_dir = tmp_path / f"fault-{call}"

        row = _screen(market, data_dir, "SYNA")

        assert row["error"] is not None and "Diagnostic ID" in row["error"], (call, market.calls[call - 1][0])
        assert _screening_files(data_dir) == []


def _value(market: MarketFixture, data_dir: Path, ticker: str, monkeypatch) -> dict:
    from server.features.stock_selection.valuation import MarketData, ValuationConfig, ValuationEngine

    monkeypatch.setattr(
        "server.features.stock_selection.valuation.fetch_market_data",
        lambda *_args, **_kwargs: MarketData(
            us_risk_free_rate=0.04, us_erp=0.05, fetched_at=datetime.now(UTC).isoformat()
        ),
    )
    engine = ValuationEngine(str(data_dir), data_source="sharadar", provider=market.provider(max_age_hours=24))
    return engine.run(ValuationConfig(tickers=[ticker]))["results"][0]


def test_a_dividend_observation_with_a_list_table_gives_one_valuation_error_row(tmp_path, market_fixture, monkeypatch):
    from server.features.stock_selection.valuation import MarketData, ValuationConfig, ValuationEngine

    market = market_fixture(["SYNA", "SYNB"])
    dividends = market._dividends

    def listed_table_for_syna(body):
        answer = dividends(body)
        if body["ticker"] == "SYNA":
            for observation in answer["observations"]:
                identity = json.loads(observation["identity"])
                observation["identity"] = json.dumps({**identity, "table": [identity["table"]]}, sort_keys=True)
        return answer

    market._dividends = listed_table_for_syna
    monkeypatch.setattr(
        "server.features.stock_selection.valuation.fetch_market_data",
        lambda *_args, **_kwargs: MarketData(
            us_risk_free_rate=0.04, us_erp=0.05, fetched_at=datetime.now(UTC).isoformat()
        ),
    )
    engine = ValuationEngine(str(tmp_path), data_source="sharadar", provider=market.provider(max_age_hours=24))

    rows = {row["ticker"]: row for row in engine.run(ValuationConfig(tickers=["SYNA", "SYNB"]))["results"]}

    assert (rows["SYNA"]["error"] is not None, rows["SYNB"]["error"]) == (True, None)


def test_an_observation_that_breaks_the_sharadar_identity_rules_gives_one_valuation_error_row(
    tmp_path, market_fixture, monkeypatch
):
    from server.features.stock_selection.valuation import MarketData, ValuationConfig, ValuationEngine

    market = market_fixture(["SYNA", "SYNB"])
    observation = market._observation

    def other_dimension_for_syna(table_name, ticker, **query):
        value = observation(table_name, ticker, **query)
        if ticker == "SYNA" and table_name == "SF1":
            _other_dimension(value)
        return value

    market._observation = other_dimension_for_syna
    monkeypatch.setattr(
        "server.features.stock_selection.valuation.fetch_market_data",
        lambda *_args, **_kwargs: MarketData(
            us_risk_free_rate=0.04, us_erp=0.05, fetched_at=datetime.now(UTC).isoformat()
        ),
    )
    engine = ValuationEngine(str(tmp_path), data_source="sharadar", provider=market.provider(max_age_hours=24))

    rows = {row["ticker"]: row for row in engine.run(ValuationConfig(tickers=["SYNA", "SYNB"]))["results"]}

    assert rows["SYNA"]["error"] is not None
    assert rows["SYNB"]["error"] is None


@pytest.mark.parametrize(
    "meta",
    [stock_meta("SYNA"), stock_meta("SYNA", **REIT_META), stock_meta("SYNA", **FINANCIAL_META), fund_meta("SYNA")],
    ids=["stock", "reit", "financial", "etf"],
)
def test_source_invalid_at_each_provider_call_of_a_valuation_row_gives_an_error_row(
    tmp_path, market_fixture, meta, monkeypatch
):
    clean = market_fixture(["SYNA"])
    clean.meta["SYNA"] = meta
    assert _value(clean, tmp_path / "clean", "SYNA", monkeypatch)["error"] is None
    calls = len(clean.calls)

    for call in range(1, calls + 1):
        market = market_fixture(["SYNA"], fault=_fault_at(call))
        market.meta["SYNA"] = meta

        row = _value(market, tmp_path / f"fault-{call}", "SYNA", monkeypatch)

        assert row["error"] is not None and "Diagnostic ID" in row["error"], (call, market.calls[call - 1][0])


def test_a_reit_without_statements_is_a_warning_row_but_source_invalid_is_an_error_row(tmp_path, market_fixture):
    empty = market_fixture(["SYNA"])
    empty.meta["SYNA"] = stock_meta("SYNA", **REIT_META)
    empty.sf1["SYNA"] = []
    invalid = market_fixture(
        ["SYNA"], fault=lambda _number, name, _body: problem("source_invalid") if name == "statements" else None
    )
    invalid.meta["SYNA"] = stock_meta("SYNA", **REIT_META)

    warning_row = _screen(empty, tmp_path / "empty", "SYNA")
    error_row = _screen(invalid, tmp_path / "invalid", "SYNA")

    assert warning_row["error"] is None and warning_row["type"] == "reit"
    assert any("proxy" in warning or "unavailable" in warning for warning in warning_row["warnings"])
    assert error_row["error"] is not None
    assert _screening_files(tmp_path / "invalid") == []


@pytest.mark.parametrize("meta", [{}, REIT_META, FINANCIAL_META], ids=["stock", "reit", "financial"])
def test_a_sharadar_filer_without_a_current_annual_report_gives_error_rows(tmp_path, market_fixture, meta, monkeypatch):
    market = market_fixture(["SYNA", "SYNB"])
    market.meta["SYNA"] = stock_meta("SYNA", **meta)
    market.sf1["SYNA"] = _aged(market.sf1["SYNA"], 4)

    screened = _screen(market, tmp_path / "screen", "SYNA")
    valued = _value(market, tmp_path / "value", "SYNA", monkeypatch)

    assert screened["error"] is not None and valued["error"] is not None
    assert valued["fair_value"] is None
    assert _screening_files(tmp_path / "screen") == []
    assert _screen(market, tmp_path / "screen", "SYNB")["error"] is None


def test_annual_data_of_two_sf1_snapshots_gives_one_error_row(tmp_path, market_fixture):
    market = market_fixture(["SYNA"])
    statements = market._statements

    def refreshed_for_cash_flow(body):
        answer = statements(body)
        if body["kind"] == "cashflow":
            for entry in answer["observations"]:
                entry["sha256"] = "1" * 64
        return answer

    market._statements = refreshed_for_cash_flow

    assert _screen(market, tmp_path, "SYNA")["error"] is not None
    assert _screening_files(tmp_path) == []


def test_a_sharadar_row_has_a_price_but_no_market_capitalization(tmp_path, market_fixture):
    row = _screen(market_fixture(["SYNA"]), tmp_path, "SYNA")

    assert row["error"] is None and row["price"] > 0
    assert (row["market_cap"], row["free_cash_flow_yield"]) == (None, None)


def test_a_provider_update_misses_the_screening_cache_once(tmp_path, market_fixture):
    first = market_fixture(["SYNA"])
    engine = ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=first.provider())
    engine.run(["SYNA"])
    envelope = json.loads(_screening_files(tmp_path)[0].read_text(encoding="utf-8"))
    hit = ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=first.provider())
    updated = market_fixture(["SYNA"], plugin={**PLUGIN, "version": "1.0.1"})
    miss = ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=updated.provider())

    assert envelope["provider_plugins"] == {"provider": PLUGIN, "fii_fundamentals": None}
    assert "provider_plugin" not in envelope["result"]["cache_identity"]
    assert hit.run(["SYNA"])["meta"]["cache_hits"] == 1
    assert miss.run(["SYNA"])["meta"]["cache_hits"] == 0


def test_a_screening_cache_entry_from_before_the_plugins_misses_once(tmp_path, market_fixture):
    market = market_fixture(["SYNA"])
    ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=market.provider()).run(["SYNA"])
    path = _screening_files(tmp_path)[0]
    envelope = json.loads(path.read_text(encoding="utf-8"))
    envelope.pop("provider_plugins")
    path.write_text(json.dumps(envelope), encoding="utf-8")

    engine = ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=market.provider())

    assert engine.run(["SYNA"])["meta"]["cache_hits"] == 0
    assert engine.run(["SYNA"])["meta"]["cache_hits"] == 1


class _OfflineFII:
    info = {
        "longName": "Synthetic FII",
        "currency": "BRL",
        "beta": 0.5,
        "quoteType": "EQUITY",
        "sector": "Real Estate",
        "industry": "REIT—Diversified",
    }
    financials = pd.DataFrame()
    balance_sheet = pd.DataFrame()
    cashflow = pd.DataFrame()

    def get_dividends(self, period):
        return pd.Series(
            [2.0, 2.0, 2.0, 2.0],
            index=pd.DatetimeIndex(
                [pd.Timestamp.now(tz="UTC") - pd.Timedelta(days=days) for days in (300, 200, 100, 10)]
            ),
        )

    def history(self, **_query):
        observed_at = pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=1)
        return pd.DataFrame({"Close": [100.0]}, index=pd.DatetimeIndex([observed_at]))


def _fii_row(tmp_path, monkeypatch, funds: MarketFixture | None):
    ticker = TickerData("HGLG11.SA")
    ticker._TickerData__yf = _OfflineFII()
    engine = ScreeningEngine(
        data_dir=str(tmp_path), fund_provider=None if funds is None else funds.provider(binding=FII_BINDING)
    )
    engine._resolved_tickers["HGLG11.SA"] = (ticker, ticker.info, "fii")
    engine.set_fii_params(FIIMarketParams(coe_damo=0.12, perpetual_growth=0.05))
    monkeypatch.setattr(stock_screening, "_get_price_momentum", lambda _ticker, **_kwargs: None)
    before = datetime.now(UTC).replace(microsecond=0)
    result = engine._screen_single("HGLG11.SA")
    after = datetime.now(UTC)
    _write_cache(
        str(tmp_path),
        result,
        "yfinance",
        identity=engine._cache_identity("HGLG11.SA"),
        provider_plugins=engine._cache_provider_plugins("HGLG11.SA"),
    )
    return result, before, after


def _assert_unavailable(tmp_path, result, before, after, plugin):
    entry = result.data_provenance["auxiliary"]["fii_fundamentals"]
    attempted = datetime.fromisoformat(entry["attempted_at"])
    assert entry["status"] == "unavailable"
    assert before <= attempted <= after
    assert entry["source_fetched_at"] is None and entry["sha256"] is None
    assert entry["provider_plugin"] == plugin
    assert result.valor_patrimonial is None and result.dy_12m is None
    assert "FundsExplorer display data unavailable" in result.warnings
    assert _valid_auxiliary_observation(entry)
    assert result.pv_damo == 120.0
    validate_quality_result_dict(result.to_dict())
    assert _screening_files(tmp_path) == []


@pytest.mark.parametrize(
    "changes",
    [
        {"fetched_at": (datetime.now(UTC) - timedelta(hours=25)).strftime("%Y-%m-%dT%H:%M:%SZ")},
        {"fetched_at": (datetime.now(UTC) + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ")},
        {"provider_ticker": "XPML11"},
        {"valor_patrimonial": "0"},
        {"source_url": "https://www.fundsexplorer.com.br/funds/xpml11"},
        {"response_url": "https://www.fundsexplorer.com.br/funds/xpml11"},
        {"ticker": "XPML11.SA"},
        {"attempted_at": (datetime.now(UTC) + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ")},
        {"p_vp": "0"},
        {"patrimonio_liquido": "0"},
        {"dy_12m": "0"},
        {"dy_12m": "1.5"},
        {"segmento": "Log\u00edstica\n"},
        {"gestor": "G" * 201},
        {"warnings": [""]},
        {"valor_patrimonial": None},
    ],
    ids=[
        "stale",
        "future-fetched-at",
        "wrong-identity",
        "out-of-bounds",
        "source-url-of-another-fund",
        "response-url-of-another-fund",
        "ticker-of-another-fund",
        "future-attempt",
        "p-vp-bound",
        "net-worth-bound",
        "yield-lower-bound",
        "yield-upper-bound",
        "segment-text",
        "manager-text",
        "warning-text",
        "missing-book-value",
    ],
)
def test_an_fii_observation_that_fails_the_host_check_is_unavailable_with_host_times(tmp_path, monkeypatch, changes):
    early = (datetime.now(UTC) - timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
    answer = {**fund_answer("HGLG11.SA", attempted_at=early), **changes}
    funds = fund_fixture({"HGLG11.SA": answer})

    result, before, after = _fii_row(tmp_path, monkeypatch, funds)
    again, _before, _after = _fii_row(tmp_path, monkeypatch, funds)

    _assert_unavailable(tmp_path, result, before, after, funds.plugin)
    assert funds.operations() == ["fund_fundamentals", "fund_fundamentals"]
    assert again.data_provenance["auxiliary"]["fii_fundamentals"]["status"] == "unavailable"


@pytest.mark.parametrize(
    "attempted",
    ["between-the-host-times", "fraction-in-the-receipt-second", "future", "naive"],
)
def test_an_fii_error_answer_keeps_only_a_valid_attempt_time(tmp_path, monkeypatch, attempted):
    answer = fund_answer(
        "HGLG11.SA",
        response_url=None,
        provider_ticker=None,
        valor_patrimonial=None,
        dy_12m=None,
        fetched_at=None,
        error="synthetic outage",
    )
    funds = fund_fixture({"HGLG11.SA": answer})
    if attempted == "future":
        answer["attempted_at"] = (datetime.now(UTC) + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    elif attempted == "naive":
        answer["attempted_at"] = datetime.now(UTC).replace(tzinfo=None).isoformat()
    else:
        reply = funds._fund_fundamentals
        stamp = "%Y-%m-%dT%H:%M:%SZ" if attempted == "between-the-host-times" else "%Y-%m-%dT%H:%M:%S.999999Z"

        def reply_with_the_current_time(body):
            answer["attempted_at"] = datetime.now(UTC).strftime(stamp)
            return reply(body)

        funds._fund_fundamentals = reply_with_the_current_time

    result, before, after = _fii_row(tmp_path, monkeypatch, funds)

    entry = result.data_provenance["auxiliary"]["fii_fundamentals"]
    assert entry["status"] == "unavailable"
    assert datetime.fromisoformat(entry["attempted_at"]) <= datetime.fromisoformat(entry["retrieved_at"])
    if attempted == "between-the-host-times":
        assert entry["attempted_at"] == f"{answer['attempted_at'][:-1]}+00:00"
    else:
        assert before <= datetime.fromisoformat(entry["attempted_at"]) <= after
    assert _valid_auxiliary_observation(entry)
    assert _screening_files(tmp_path) == []


@pytest.mark.parametrize("failure", [problem("source_invalid"), problem("source_unavailable", 503), PluginCrashed("x")])
def test_an_fii_plugin_failure_is_unavailable_and_the_dividend_valuation_continues(tmp_path, monkeypatch, failure):
    funds = fund_fixture({"HGLG11.SA": fund_answer("HGLG11.SA")}, fault=lambda *_args: failure)

    result, before, after = _fii_row(tmp_path, monkeypatch, funds)

    _assert_unavailable(tmp_path, result, before, after, funds.plugin)


def test_without_an_fii_plugin_the_entry_is_unavailable_with_no_plugin_identity(tmp_path, monkeypatch):
    result, before, after = _fii_row(tmp_path, monkeypatch, None)

    _assert_unavailable(tmp_path, result, before, after, None)


def test_an_invalid_fii_answer_then_a_valid_one_is_observed(tmp_path, monkeypatch):
    funds = fund_fixture({"HGLG11.SA": fund_answer("HGLG11.SA", provider_ticker="XPML11")})
    _fii_row(tmp_path / "first", monkeypatch, funds)
    funds.funds["HGLG11.SA"] = fund_answer("HGLG11.SA", dy_12m="0.08")

    result, _before, _after = _fii_row(tmp_path / "second", monkeypatch, funds)

    entry = result.data_provenance["auxiliary"]["fii_fundamentals"]
    assert entry["status"] == "observed"
    assert entry["provider_plugin"] == funds.plugin
    assert result.valor_patrimonial == 166.41 and result.dy_12m == 0.08
    assert len(_screening_files(tmp_path / "second")) == 1


def test_a_csv_that_a_concurrent_writer_replaces_before_the_manifest_is_never_reused(
    tmp_path, market_fixture, monkeypatch
):
    import server.platform.market_data.downloads as downloads

    publish = downloads._atomic_publish_file

    def publish_then_lose_the_race(source, destination):
        publish(source, destination)
        Path(destination).write_text("Date,Close,Adj Close\n2024-01-31,999,999\n", encoding="utf-8")

    monkeypatch.setattr(downloads, "_atomic_publish_file", publish_then_lose_the_race)
    path = download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=market_fixture(["SYNA"]).provider())

    with pytest.raises(ValueError, match="do not match"):
        downloads._validate_cached_ticker_artifact(path, "SYNA", "sharadar", "1990-01-01", PLUGIN)


def test_a_yahoo_csv_that_a_concurrent_writer_replaces_before_the_manifest_is_never_reused(tmp_path, monkeypatch):
    import sys
    from types import SimpleNamespace

    import server.platform.market_data.downloads as downloads

    frame = pd.DataFrame(
        {
            "Open": [100.0] * 5,
            "High": [101.0] * 5,
            "Low": [99.0] * 5,
            "Close": [100.0] * 5,
            "Adj Close": [50.0, 50.0, 50.5, 50.5, 50.5],
            "Volume": [100_000] * 5,
            "Dividends": [0.0, 0.0, 0.5, 0.0, 0.0],
            "Stock Splits": [0.0] * 5,
        },
        index=pd.DatetimeIndex(["2020-01-31", "2020-02-28", "2020-03-16", "2020-03-31", "2020-04-30"], name="Date"),
    )
    monkeypatch.setitem(
        sys.modules,
        "yfinance",
        SimpleNamespace(
            download=lambda _ticker, **_kwargs: frame.copy(),
            Ticker=lambda _ticker: SimpleNamespace(get_history_metadata=lambda: {"currency": "USD"}),
        ),
    )
    write = downloads._atomic_write_dataframe_csv

    def write_then_lose_the_race(written, path, **kwargs):
        digest = write(written, path, **kwargs)
        write(written.iloc[1:], path, **kwargs)
        return digest

    monkeypatch.setattr(downloads, "_atomic_write_dataframe_csv", write_then_lose_the_race)
    path = download_ticker("SYNA", str(tmp_path))

    with pytest.raises(ValueError, match="do not match"):
        downloads._validate_cached_ticker_artifact(path, "SYNA", "yfinance", "1990-01-01")


def test_a_snapshot_capture_refuses_a_cache_of_another_plugin_version(tmp_path, market_fixture):
    from server.features.strategy.provenance import _copy_strategy_data_artifacts
    from tools.seed_demo_data import seed_strategy_market_data

    data_dir = tmp_path / "data"
    seed_strategy_market_data(data_dir, force=True)
    newer = market_fixture(["SYNA"], plugin={**PLUGIN, "version": "1.0.1"})
    download_ticker("SYNA", str(data_dir), data_source="sharadar", provider=newer.provider())
    pinned = market_fixture(["SYNA"]).provider()
    snapshot = tmp_path / "snapshot"
    snapshot.mkdir()

    with pytest.raises(RuntimeError, match="another plug-in version"):
        _copy_strategy_data_artifacts(data_dir, snapshot, ["SYNA"], "sharadar", "USD", provider=pinned)
    _copy_strategy_data_artifacts(
        data_dir, tmp_path / "accepted", ["SYNA"], "sharadar", "USD", provider=newer.provider()
    )


@pytest.mark.parametrize(
    ("operation", "body", "malform", "read"),
    [
        (
            "validate",
            {"ticker": "SYNA"},
            lambda answer: answer.pop("name"),
            lambda provider: provider.validate("SYNA"),
        ),
        (
            "validate",
            {"ticker": "SYNA"},
            lambda answer: answer.__setitem__("name", "N" * 201),
            lambda provider: provider.validate("SYNA"),
        ),
        (
            "validate",
            {"ticker": "SYNA"},
            lambda answer: answer.__setitem__("name", "Synthetic\x07Name"),
            lambda provider: provider.validate("SYNA"),
        ),
        (
            "prices",
            {"ticker": "SYNA", "start": "2026-01-01"},
            lambda answer: answer.__setitem__("price_currency", "usd!"),
            lambda provider: provider.prices("SYNA", "2026-01-01", force_refresh=False),
        ),
        (
            "fund_fundamentals",
            {"ticker": "HGLG11.SA"},
            lambda answer: answer.pop("segmento"),
            lambda provider: provider.fund_fundamentals("HGLG11.SA"),
        ),
    ],
    ids=[
        "validate-without-name",
        "overlong-name",
        "control-character-name",
        "invalid-currency",
        "fund-without-a-field",
    ],
)
def test_a_reply_without_a_required_field_is_source_invalid(market_fixture, operation, body, malform, read):
    market = market_fixture(["SYNA"])
    market.funds["HGLG11.SA"] = fund_answer("HGLG11.SA")
    answer = getattr(market, f"_{operation}")(body)
    malform(answer)
    provider = _serving(answer)

    with pytest.raises(SourceInvalid):
        read(provider)


def test_a_source_invalid_classification_read_is_not_hidden_by_a_later_retry(tmp_path):
    ticker = "ABCD11.SA"
    market = MarketFixture(meta={ticker: fund_meta(ticker)}, fault=_fault_at(1))
    engine = ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=market.provider())

    assert engine.requires_fii_params([ticker]) is False
    row = engine.run([ticker], force_refresh=True)["results"][0]

    assert row["error"] is not None
    assert _screening_files(tmp_path) == []


def test_an_fii_plugin_update_misses_the_screening_cache_and_an_etf_candidate_ignores_it(tmp_path, monkeypatch):
    class OfflineETF(_OfflineFII):
        info = {"longName": "Synthetic ETF", "currency": "BRL", "quoteType": "ETF"}

    def offline_yahoo(symbol):
        return OfflineETF() if symbol.startswith("ABCD11") else _OfflineFII()

    monkeypatch.setattr(stock_screening.yf, "Ticker", offline_yahoo)
    monkeypatch.setattr(stock_screening, "_get_price_momentum", lambda _ticker, **_kwargs: None)
    funds = fund_fixture({"HGLG11.SA": fund_answer("HGLG11.SA")})
    updated = MarketFixture(funds={"HGLG11.SA": fund_answer("HGLG11.SA")}, plugin={**FII_PLUGIN, "version": "0.1.2"})

    def screen(fixture):
        engine = ScreeningEngine(
            str(tmp_path),
            sma_periods=3,
            fii_params=FIIMarketParams(coe_damo=0.12, perpetual_growth=0.05),
            fund_provider=fixture.provider(binding=FII_BINDING),
        )
        return engine.run(["HGLG11.SA", "ABCD11.SA"])

    first = screen(funds)
    assert [row["error"] for row in first["results"]] == [None, None]
    assert [row["type"] for row in first["results"]] == ["fii", "etf"]

    assert screen(funds)["meta"]["cache_hits"] == 2
    assert screen(updated)["meta"]["cache_hits"] == 1
    assert screen(updated)["meta"]["cache_hits"] == 2


@pytest.mark.parametrize(
    "malform",
    [
        lambda observation: observation.__setitem__("identity", observation["identity"].replace("SYNB", "SYNA")),
        lambda observation: observation.__setitem__("source_fetched_at", "2026-13-45T25:61:61Z"),
        lambda observation: observation.__setitem__("source_fetched_at", "2999-01-01T00:00:00Z"),
        _other_dimension,
        lambda observation: observation.__setitem__("source", "SHARADAR/SEP"),
    ],
    ids=[
        "identity-of-another-ticker",
        "impossible-time",
        "future-time",
        "other-dimension",
        "other-source-table",
    ],
)
def test_a_bad_observation_gives_one_error_row_and_keeps_the_other_rows(tmp_path, market_fixture, malform):
    market = market_fixture(["SYNA", "SYNB"])
    observation = market._observation

    def bad_for_synb(table_name, ticker, **query):
        value = observation(table_name, ticker, **query)
        if ticker == "SYNB" and table_name == "SF1":
            malform(value)
        return value

    market._observation = bad_for_synb
    engine = ScreeningEngine(str(tmp_path), sma_periods=3, data_source="sharadar", provider=market.provider())

    rows = {row["ticker"]: row for row in engine.run(["SYNA", "SYNB"], force_refresh=True)["results"]}

    assert rows["SYNA"]["error"] is None
    assert rows["SYNB"]["error"] is not None
    assert [path.stem for path in _screening_files(tmp_path)] == ["SYNA"]


def test_an_fii_entry_that_expires_between_the_two_checks_stays_in_the_plugin_and_the_next_call_refreshes_it(
    tmp_path, monkeypatch
):
    fetched_at = datetime.now(UTC) - timedelta(hours=24) + timedelta(minutes=10)
    raw_cache = {"HGLG11.SA": fund_answer("HGLG11.SA", fetched_at=fetched_at.strftime("%Y-%m-%dT%H:%M:%S.%fZ"))}
    funds = fund_fixture({})
    elapsed = {"value": timedelta(0)}

    class SharedClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.now(tz) + elapsed["value"]

    monkeypatch.setattr(stock_selection_contract, "datetime", SharedClock)

    def serve_from_the_raw_cache(body):
        entry = raw_cache[body["ticker"]]
        age = SharedClock.now(UTC) - datetime.fromisoformat(entry["fetched_at"].replace("Z", "+00:00"))
        if age > timedelta(hours=24):
            entry = raw_cache[body["ticker"]] = fund_answer(body["ticker"], dy_12m="0.09")
        elapsed["value"] = timedelta(minutes=20)
        return funds._envelope(body["ticker"], dict(entry), [])

    funds._fund_fundamentals = serve_from_the_raw_cache
    rejected, before, after = _fii_row(tmp_path / "first", monkeypatch, funds)
    kept = raw_cache["HGLG11.SA"]["fetched_at"]
    refreshed, _before, _after = _fii_row(tmp_path / "second", monkeypatch, funds)

    _assert_unavailable(tmp_path / "first", rejected, before, after, funds.plugin)
    assert kept == fetched_at.strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    assert refreshed.data_provenance["auxiliary"]["fii_fundamentals"]["status"] == "observed"
    assert refreshed.dy_12m == 0.09


def test_duplicate_dates_in_a_long_price_history_give_an_error_row_and_no_cache_entry(tmp_path, market_fixture):
    market = market_fixture(["SYNA"])
    prices = market.prices_of

    def duplicate_in_long_windows(ticker, start):
        rows = prices(ticker, start)
        if len(rows) > 30:
            rows.insert(5, dict(rows[5]))
        return rows

    market.prices_of = duplicate_in_long_windows

    row = _screen(market, tmp_path, "SYNA")

    assert row["error"] is not None
    assert _screening_files(tmp_path) == []


@pytest.mark.parametrize(
    "malform",
    [
        lambda answer: answer.__setitem__("unexpected", 1),
        lambda answer: answer["provenance"].__setitem__("retrieved_at", "2999-01-01T00:00:00Z"),
        lambda answer: answer["provenance"].__setitem__("source", ""),
        lambda answer: answer["provenance"].__setitem__("identity", ""),
    ],
    ids=["unknown-field", "future-retrieval", "empty-source", "empty-identity"],
)
def test_the_answer_envelope_must_match_the_contract(market_fixture, malform):
    market = market_fixture(["SYNA"])
    answer = market._validate({"ticker": "SYNA"})
    malform(answer)

    with pytest.raises(SourceInvalid):
        _serving(answer).validate("SYNA")


@pytest.mark.parametrize(
    ("ticker", "accepted"),
    [("SPY", True), ("QQQ", False), (7, False), (None, False)],
    ids=["benchmark", "other-ticker", "integer", "missing"],
)
def test_an_info_request_with_beta_may_name_only_its_benchmark_besides_the_ticker(market_fixture, ticker, accepted):
    market = market_fixture(["SYNA"])
    answer = market._info({"ticker": "SYNA", "beta": True})
    benchmark = market._observation("SFP", "SPY", start="2021-01-01")
    identity = json.loads(benchmark["identity"])
    if ticker is None:
        identity.pop("ticker")
    else:
        identity["ticker"] = ticker
    benchmark["identity"] = json.dumps(identity, sort_keys=True, separators=(",", ":"))
    answer["observations"].append(benchmark)
    provider = _serving(answer)

    if accepted:
        with provider.capture_provenance() as captured:
            provider.info("SYNA", beta=True)
        assert any(observation["identity"]["ticker"] == "SPY" for observation in captured.values())
    else:
        with pytest.raises(SourceInvalid):
            provider.info("SYNA", beta=True)
    with pytest.raises(SourceInvalid):
        _serving(market._info({"ticker": "SYNA", "beta": False}) | {"observations": [benchmark]}).info(
            "SYNA", beta=False
        )


def test_concurrent_secret_writers_keep_every_key(tmp_path):
    import subprocess
    import sys

    script = (
        "import sys; from server.plugins import secrets; "
        "[secrets.write_secret(sys.argv[1], f'secret_{sys.argv[2]}_{n}', 'synthetic') for n in range(25)]"
    )
    writers = [
        subprocess.Popen([sys.executable, "-c", script, str(tmp_path), str(index)], cwd=ROOT) for index in range(6)
    ]
    assert [writer.wait(60) for writer in writers] == [0] * 6

    stored = json.loads((tmp_path / ".secrets.json").read_text(encoding="utf-8"))
    assert len(stored) == 150


def test_a_manifest_with_a_malformed_plugin_identity_is_rejected(tmp_path):
    from server.platform.market_data.downloads import _read_ticker_manifest

    path = tmp_path / "SYNA.csv"
    path.write_text("Date,Close,Adj Close\n2024-01-31,1,1\n", encoding="utf-8")
    _write_ticker_manifest(str(path), "SYNA", "sharadar", "1990-01-01", "USD", {**PLUGIN, "version": ""})

    with pytest.raises(ValueError, match="invalid provider_plugin"):
        _read_ticker_manifest(str(path), "SYNA", "sharadar")


def test_a_named_download_needs_the_provider_of_its_data_source(tmp_path, market_fixture):
    other = market_fixture(["SYNA"]).provider(binding={"provider_id": "fixture"})

    with pytest.raises(ValueError, match="requires its configured provider"):
        download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=other)
    with pytest.raises(ValueError, match="requires its configured provider"):
        ScreeningEngine(str(tmp_path), data_source="sharadar", provider=other)


AUDIT = {
    "server/features/stock_selection/stock_screening.py": {
        "compute_fscore_nonfinancial": (1, 0),
        "compute_fscore_financial": (1, 0),
        "compute_momentum_score": (0, 1),
        "_get_eps_momentum": (1, 0),
        "_get_eps_growth": (1, 0),
        "_get_ffo_momentum": (1, 0),
        "_get_price_momentum": (1, 0),
        "compute_fscore_sma": (2, 0),
        "fetch_fii_market_params": (0, 1),
        "compute_quality_metrics": (1, 0),
        "_read_cache": (0, 1),
        "normalized_as_of": (0, 1),
        "_remember": (0, 1),
        "requires_fii_params": (0, 1),
        "_screen_ticker": (0, 1),
        "_fii_fundamentals": (0, 1),
        "_screen_single": (2, 1),
    },
    "server/features/stock_selection/valuation.py": {
        "fetch_us_risk_free_rate": (0, 1),
        "fetch_br_country_risk": (0, 1),
        "fetch_br_risk_free_rate": (0, 1),
        "calculate_earnings_growth": (1, 0),
        "calculate_dividend_metrics": (1, 0),
        "compute_pe_history": (1, 0),
        "value_stock": (0, 2),
        "value_etf": (0, 1),
        "value_financial": (0, 1),
        "value_reit": (0, 1),
        "value_fii": (0, 1),
        "prepare": (0, 1),
        "_run": (0, 1),
        "value": (0, 1),
    },
}


@pytest.mark.parametrize("source", sorted(AUDIT))
def test_each_broad_except_of_the_engines_follows_the_propagation_audit(source):
    import ast

    def handles(handler, name):
        names = handler.type.elts if isinstance(handler.type, ast.Tuple) else [handler.type]
        return any(isinstance(item, ast.Name) and item.id == name for item in names)

    def broad(handler):
        return handler.type is None or handles(handler, "Exception") or handles(handler, "BaseException")

    found: dict[str, list[int]] = {}

    class Visitor(ast.NodeVisitor):
        def __init__(self):
            self.functions = []

        def visit_FunctionDef(self, node):
            self.functions.append(node.name)
            self.generic_visit(node)
            self.functions.pop()

        visit_AsyncFunctionDef = visit_FunctionDef

        def visit_Try(self, node):
            for index, handler in enumerate(node.handlers):
                if broad(handler):
                    passes = any(
                        handles(other, "MarketDataFault")
                        and len(other.body) == 1
                        and isinstance(other.body[0], ast.Raise)
                        and other.body[0].exc is None
                        for other in node.handlers[:index]
                    )
                    counts = found.setdefault(self.functions[-1], [0, 0])
                    counts[0 if passes else 1] += 1
            self.generic_visit(node)

    Visitor().visit(ast.parse((ROOT / source).read_text(encoding="utf-8")))

    assert {name: tuple(counts) for name, counts in found.items()} == AUDIT[source]


async def test_explore_skips_a_failed_ticker_whose_cached_pair_has_another_plugin_version(tmp_path, monkeypatch):
    import shutil

    from httpx import ASGITransport, AsyncClient

    from server.api import app
    from server.platform import runtime
    from server.plugins import market as market_plugins
    from tools.seed_demo_data import DEMO_STRATEGY_TICKERS, seed_strategy_market_data

    seed_strategy_market_data(tmp_path, force=False)
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    sharadar = tmp_path / "cache" / "sharadar"
    sharadar.mkdir()
    for ticker in DEMO_STRATEGY_TICKERS:
        source = tmp_path / "cache" / "yahoo" / f"{ticker}.csv"
        shutil.copyfile(source, sharadar / source.name)
        _write_ticker_manifest(str(sharadar / source.name), ticker, "sharadar", "1990-01-01", "USD", PLUGIN)
    failed = "VOO"
    updated = MarketFixture(
        meta={ticker: fund_meta(ticker) for ticker in DEMO_STRATEGY_TICKERS},
        plugin={**PLUGIN, "version": "1.0.1"},
        fault=lambda _number, name, body: (
            problem("source_unavailable", 503) if name == "prices" and body["ticker"] == failed else None
        ),
    )
    monkeypatch.setattr(market_plugins, "market_provider", lambda *_args, **_kwargs: updated.provider())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/cluster",
            json={"categories": ["US Large Cap"], "data_source": "sharadar", "n_clusters": 3, "stability_bootstrap": 0},
        )

    frames = [json.loads(line) for line in response.text.splitlines() if line]
    done = [frame["data"] for frame in frames if frame.get("type") == "done"]
    assert done, [frame for frame in frames if frame.get("type") == "error"]
    names = {item["name"] for item in done[0]["provenance"]["data"]["files"]}
    assert f"sharadar:{failed}" not in names
    assert all(
        item["provider_plugin"]["version"] == "1.0.1"
        for item in done[0]["provenance"]["data"]["files"]
        if not item["name"].endswith(":manifest")
    )


@pytest.mark.parametrize(
    "dates",
    [("2025-12-30", "2025-12-31"), ("2026-01-02", "2999-01-04")],
    ids=["before-the-start", "in-the-future"],
)
def test_a_price_row_outside_the_requested_window_is_never_published(tmp_path, dates):
    market = MarketFixture(
        meta={"SYNA": stock_meta("SYNA")},
        prices=lambda _ticker, _start: [{"date": day, "close": 10.0, "closeadj": 10.0} for day in dates],
    )

    with pytest.raises(SourceInvalid):
        download_ticker("SYNA", str(tmp_path), start="2026-01-01", data_source="sharadar", provider=market.provider())
    assert not list(tmp_path.rglob("*.csv")) and not list(tmp_path.rglob("*.manifest.json"))


def test_prices_in_another_currency_than_the_metadata_give_error_rows(tmp_path, market_fixture, monkeypatch):
    market = market_fixture(["SYNA"])
    prices = market._prices

    def other_currency(body):
        answer = prices(body)
        answer["price_currency"] = "GBP"
        for column in answer["table"]["columns"]:
            if column["unit"] is not None:
                column["unit"] = "GBP"
        return _rehashed(answer)

    market._prices = other_currency

    screened = _screen(market, tmp_path / "screen", "SYNA")
    valued = _value(market, tmp_path / "value", "SYNA", monkeypatch)

    assert screened["error"] is not None and valued["error"] is not None
    assert _screening_files(tmp_path / "screen") == []


@pytest.mark.parametrize(
    ("operation", "body", "malform", "read"),
    [
        (
            "dividends",
            {"ticker": "SYNA"},
            lambda answer: answer["table"]["rows"].reverse(),
            lambda provider: provider.dividends("SYNA"),
        ),
        (
            "info",
            {"ticker": "SYNA", "beta": False},
            lambda answer: answer["info"].__setitem__("trailingPE", "12"),
            lambda provider: provider.info("SYNA", beta=False),
        ),
        (
            "info",
            {"ticker": "SYNA", "beta": False},
            lambda answer: answer["info"].__setitem__("sharesOutstanding", "25000000"),
            lambda provider: provider.info("SYNA", beta=False),
        ),
        (
            "prices",
            {"ticker": "SYNA", "start": "2026-01-01"},
            lambda answer: answer["table"]["rows"][0].__setitem__(4, "0"),
            lambda provider: provider.prices("SYNA", "2026-01-01", force_refresh=False),
        ),
        (
            "prices",
            {"ticker": "SYNA", "start": "2026-01-01"},
            lambda answer: answer["table"]["rows"][0].__setitem__(5, "-1.5"),
            lambda provider: provider.prices("SYNA", "2026-01-01", force_refresh=False),
        ),
        (
            "prices",
            {"ticker": "SYNA", "start": "2026-01-01"},
            lambda answer: answer["table"]["columns"][4].__setitem__("unit", "EUR"),
            lambda provider: provider.prices("SYNA", "2026-01-01", force_refresh=False),
        ),
        (
            "prices",
            {"ticker": "SYNA", "start": "2026-01-01"},
            lambda answer: answer["table"]["columns"][6].__setitem__("unit", "USD"),
            lambda provider: provider.prices("SYNA", "2026-01-01", force_refresh=False),
        ),
        (
            "dividends",
            {"ticker": "SYNA"},
            lambda answer: answer["table"]["rows"].append(["2999-12-31", "1.00"]),
            lambda provider: provider.dividends("SYNA"),
        ),
        (
            "fund_fundamentals",
            {"ticker": "HGLG11.SA"},
            lambda answer: answer.__setitem__("valor_patrimonial", 166.41),
            lambda provider: provider.fund_fundamentals("HGLG11.SA"),
        ),
    ],
    ids=[
        "dividend-order",
        "unknown-info-key",
        "info-type",
        "zero-close",
        "negative-adjusted-close",
        "price-unit",
        "volume-unit",
        "future-dividend-period",
        "fund-decimal-form",
    ],
)
def test_each_remaining_adapter_check_rejects_its_case(market_fixture, operation, body, malform, read):
    market = market_fixture(["SYNA"])
    market.funds["HGLG11.SA"] = fund_answer("HGLG11.SA")
    answer = getattr(market, f"_{operation}")(body)
    malform(answer)

    with pytest.raises(SourceInvalid):
        read(_serving(answer))


@pytest.mark.parametrize("currency", ["GBP", None], ids=["other-currency", "no-currency"])
def test_a_history_read_first_still_checks_the_price_currency_against_the_metadata(market_fixture, currency):
    market = market_fixture(["SYNA"])
    market.meta["SYNA"] = stock_meta("SYNA", currency="USD")
    prices = market._prices

    def other_currency(body):
        answer = prices(body)
        answer["price_currency"] = "GBP"
        for column in answer["table"]["columns"]:
            if column["unit"] is not None:
                column["unit"] = "GBP"
        return _rehashed(answer)

    market._prices = other_currency
    if currency is None:
        info = market._info

        def without_currency(body):
            answer = info(body)
            answer["info"]["currency"] = None
            return _rehashed(answer)

        market._info = without_currency
    ticker = TickerData("SYNA", source="sharadar", provider=market.provider())

    with pytest.raises(SourceInvalid):
        ticker.history(period="5d")


def test_an_observed_fii_entry_never_attempts_after_its_receipt(tmp_path, monkeypatch):
    funds = fund_fixture({})
    answer = fund_answer("HGLG11.SA")
    reply = funds._fund_fundamentals

    def attempted_in_the_receipt_second(body):
        funds.funds["HGLG11.SA"] = {**answer, "attempted_at": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")}
        return reply(body)

    funds._fund_fundamentals = attempted_in_the_receipt_second

    result, _before, _after = _fii_row(tmp_path, monkeypatch, funds)

    entry = result.data_provenance["auxiliary"]["fii_fundamentals"]
    assert entry["status"] == "observed"
    assert datetime.fromisoformat(entry["attempted_at"]) <= datetime.fromisoformat(entry["retrieved_at"])


def test_an_fii_error_answer_keeps_a_plugin_attempt_time_from_the_receipt_microsecond(tmp_path, monkeypatch):
    from server.features.stock_selection import stock_screening

    start = datetime.now(UTC).replace(microsecond=123_400)

    class Clock(datetime):
        ticks = 0

        @classmethod
        def now(cls, tz=None):
            cls.ticks += 1
            return start + timedelta(microseconds=cls.ticks)

    funds = fund_fixture({})
    reply = funds._fund_fundamentals
    reported = {}

    def failed_in_the_receipt_microsecond(body):
        reported["at"] = Clock.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        funds.funds["HGLG11.SA"] = fund_answer(
            "HGLG11.SA",
            error="FundsExplorer page unavailable",
            valor_patrimonial=None,
            dy_12m=None,
            fetched_at=None,
            attempted_at=reported["at"],
        )
        return reply(body)

    funds._fund_fundamentals = failed_in_the_receipt_microsecond
    monkeypatch.setattr(stock_screening, "datetime", Clock)

    result, _before, _after = _fii_row(tmp_path, monkeypatch, funds)

    entry = result.data_provenance["auxiliary"]["fii_fundamentals"]
    assert entry["status"] == "unavailable"
    assert datetime.fromisoformat(entry["attempted_at"]) == datetime.fromisoformat(reported["at"])
    assert datetime.fromisoformat(entry["attempted_at"]) <= datetime.fromisoformat(entry["retrieved_at"])


def test_an_fii_attempt_time_after_the_receipt_within_a_microsecond_is_not_kept(tmp_path, monkeypatch):
    from server.features.stock_selection import stock_screening

    start = datetime.now(UTC).replace(microsecond=123_400)

    class Clock(datetime):
        ticks = 0

        @classmethod
        def now(cls, tz=None):
            cls.ticks += 1
            return start + timedelta(microseconds=cls.ticks)

    funds = fund_fixture({})
    reply = funds._fund_fundamentals

    def failed_just_after_the_receipt(body):
        receipt = start + timedelta(microseconds=Clock.ticks + 1)
        funds.funds["HGLG11.SA"] = fund_answer(
            "HGLG11.SA",
            error="FundsExplorer page unavailable",
            valor_patrimonial=None,
            dy_12m=None,
            fetched_at=None,
            attempted_at=receipt.strftime("%Y-%m-%dT%H:%M:%S.%f") + "9Z",
        )
        return reply(body)

    funds._fund_fundamentals = failed_just_after_the_receipt
    monkeypatch.setattr(stock_screening, "datetime", Clock)

    result, _before, _after = _fii_row(tmp_path, monkeypatch, funds)

    entry = result.data_provenance["auxiliary"]["fii_fundamentals"]
    assert datetime.fromisoformat(entry["attempted_at"]) < datetime.fromisoformat(entry["retrieved_at"])


@pytest.mark.parametrize("field", ["retrieved_at", "source_fetched_at"])
def test_a_provenance_time_beyond_the_last_microsecond_is_source_invalid(market_fixture, field):
    market = market_fixture(["SYNA"])
    answer = market._validate({"ticker": "SYNA"})
    answer["provenance"][field] = "9999-12-31T23:59:59.9999999Z"

    with pytest.raises(SourceInvalid):
        _serving(answer).validate("SYNA")


def test_an_fii_error_answer_for_another_fund_keeps_the_host_attempt_time(tmp_path, monkeypatch):
    reported = (datetime.now(UTC) - timedelta(seconds=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    other = fund_answer(
        "KNRI11.SA",
        error="FundsExplorer page unavailable",
        valor_patrimonial=None,
        dy_12m=None,
        fetched_at=None,
        attempted_at=reported,
    )
    funds = fund_fixture({"HGLG11.SA": other})

    result, _before, _after = _fii_row(tmp_path, monkeypatch, funds)

    entry = result.data_provenance["auxiliary"]["fii_fundamentals"]
    assert entry["status"] == "unavailable"
    assert datetime.fromisoformat(entry["attempted_at"]) > datetime.fromisoformat(reported.replace("Z", "+00:00"))


def test_an_fii_fetch_time_after_the_host_receipt_is_unavailable(tmp_path, monkeypatch):
    from server.features.stock_selection import stock_screening

    start = datetime.now(UTC).replace(microsecond=123_400) - timedelta(seconds=5)

    class Clock(datetime):
        ticks = 0

        @classmethod
        def now(cls, tz=None):
            cls.ticks += 1
            return start + timedelta(microseconds=cls.ticks)

    funds = fund_fixture({})
    reply = funds._fund_fundamentals

    def fetched_after_the_receipt(body):
        late = start + timedelta(microseconds=Clock.ticks + 2)
        funds.funds["HGLG11.SA"] = fund_answer(
            "HGLG11.SA",
            fetched_at=late.strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
            attempted_at=(start - timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        )
        return reply(body)

    funds._fund_fundamentals = fetched_after_the_receipt
    monkeypatch.setattr(stock_screening, "datetime", Clock)

    result, _before, _after = _fii_row(tmp_path, monkeypatch, funds)

    assert result.data_provenance["auxiliary"]["fii_fundamentals"]["status"] == "unavailable"


@pytest.mark.parametrize("offset", [timedelta(0), -FII_OBSERVATION_MAX_AGE], ids=["now", "at-the-age-limit"])
def test_an_fii_time_finer_than_a_microsecond_is_source_invalid(offset):
    moment = datetime.now(UTC).replace(microsecond=123_400) + offset
    funds = fund_fixture({})
    funds.funds["HGLG11.SA"] = fund_answer(
        "HGLG11.SA",
        fetched_at=moment.strftime("%Y-%m-%dT%H:%M:%S.%f") + "1Z",
        attempted_at=(moment - timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
    )

    with pytest.raises(SourceInvalid):
        funds.provider(binding=FII_BINDING).fund_fundamentals("HGLG11.SA")


@pytest.mark.parametrize("kept", [0, 1], ids=["no-observation", "metadata-observation-only"])
def test_price_rows_without_an_observation_of_the_price_query_are_never_published(tmp_path, market_fixture, kept):
    market = market_fixture(["SYNA"])
    prices = market._prices

    def without_lineage(body):
        answer = prices(body)
        answer["observations"] = answer["observations"][1:][:kept]
        return answer

    market._prices = without_lineage

    with pytest.raises(SourceInvalid):
        download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=market.provider())
    assert not list(tmp_path.rglob("*.csv"))


@pytest.mark.parametrize(
    "lineage",
    [
        "metadata",
        "other-start",
        "other-json-type",
        "no-metadata-observation",
        "price-source-of-another-table",
        "metadata-of-another-provider",
        "list-table",
        "extra-observation-of-another-provider",
        "metadata-with-an-extra-key",
        "second-price-table",
        "second-window-of-the-price-table",
    ],
)
def test_price_rows_whose_provenance_names_another_query_are_never_published(tmp_path, market_fixture, lineage):
    market = market_fixture(["SYNA"])
    prices = market._prices

    def relabelled(body):
        answer = prices(body)
        if lineage == "metadata":
            answer["provenance"]["identity"] = answer["observations"][1]["identity"]
        elif lineage == "no-metadata-observation":
            answer["observations"] = answer["observations"][:1]
        elif lineage == "price-source-of-another-table":
            answer["observations"][0]["source"] = "SHARADAR/SF1"
        elif lineage == "metadata-of-another-provider":
            identity = json.loads(answer["observations"][1]["identity"])
            answer["observations"][1]["identity"] = json.dumps({**identity, "provider": "other"}, sort_keys=True)
        elif lineage == "second-window-of-the-price-table":
            answer["observations"].append(market._observation("SEP", "SYNA", start="1900-01-01"))
        elif lineage == "second-price-table":
            answer["observations"].append(market._observation("SFP", "SYNA", start=body["start"]))
        elif lineage == "metadata-with-an-extra-key":
            identity = json.loads(answer["observations"][1]["identity"])
            answer["observations"][1]["identity"] = json.dumps({**identity, "extra": "x"}, sort_keys=True)
        elif lineage == "extra-observation-of-another-provider":
            extra = market._observation("SF1", "SYNA", dimension="MRY")
            identity = json.loads(extra["identity"])
            extra["identity"] = json.dumps({**identity, "provider": "other"}, sort_keys=True)
            answer["observations"].append(extra)
        elif lineage == "list-table":
            identity = json.loads(answer["observations"][0]["identity"])
            listed = json.dumps({**identity, "table": ["SEP"]}, sort_keys=True)
            answer["observations"][0]["identity"] = listed
            answer["provenance"]["identity"] = listed
        elif lineage == "other-json-type":
            identity = json.loads(answer["observations"][0]["identity"])
            answer["observations"][0]["identity"] = json.dumps({**identity, "adjusted": 1}, sort_keys=True)
            answer["provenance"]["identity"] = json.dumps({**identity, "adjusted": True}, sort_keys=True)
        else:
            other = market._observation("SEP", "SYNA", start="1900-01-01")
            answer["observations"][0] = other
            answer["provenance"]["identity"] = other["identity"]
        return answer

    market._prices = relabelled

    with pytest.raises(SourceInvalid):
        download_ticker("SYNA", str(tmp_path), data_source="sharadar", provider=market.provider())
    assert not list(tmp_path.rglob("*.csv"))


@pytest.mark.parametrize(
    "problem_type",
    ["urn:meridian:market-data:source_invalid", "source_invalid", "about:blank", "urn:other:source_unavailable"],
    ids=["urn", "bare", "blank", "other-urn"],
)
def test_a_problem_whose_type_and_code_differ_is_source_invalid(market_fixture, problem_type):
    from server.plugins.client import PluginProblem

    failure = PluginProblem({"type": problem_type, "code": "source_unavailable", "status": 503}, 503)
    market = market_fixture(["SYNA"], fault=lambda *_args: failure)

    with pytest.raises(SourceInvalid):
        market.provider().validate("SYNA")
