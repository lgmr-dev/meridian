import copy
import json

import numpy as np
import pandas as pd
import pytest

from server.platform.market_data.downloads import _write_ticker_manifest


def write_prices(root, ticker, *, source="yfinance", close=10.0, volume=100.0, dates=None):
    dates = pd.bdate_range("2025-01-01", periods=70) if dates is None else dates
    path = root / "cache" / ("yahoo" if source == "yfinance" else source) / f"{ticker}.csv"
    path.parent.mkdir(parents=True, exist_ok=True)
    frame = pd.DataFrame({"Date": dates, "Close": close, "Adj Close": 0.01, "Volume": volume, "Dividends": 0.0})
    frame.to_csv(path, index=False)
    _write_ticker_manifest(str(path), ticker, source, "1990-01-01", "USD")
    return path


@pytest.mark.parametrize("source", ["yfinance", "sharadar"])
def test_ranks_median_dollars_not_shares_dividend_adjusted_prices_or_spikes(tmp_path, source):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot, with_trading_representatives

    write_prices(tmp_path, "AAA", source=source, close=1, volume=500)
    volume = np.full(70, 100.0)
    volume[-1] = 100_000_000
    write_prices(tmp_path, "BBB", source=source, close=10, volume=volume)
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA", "BBB"], source, "2025-04-30")
    assert snapshot["observations"]["AAA"]["value"] == 500
    assert snapshot["observations"]["BBB"]["value"] == 1_000
    assert len(snapshot["sessions"]) == 60
    assert snapshot["provider"] == source
    result = {
        "clusters": [{"tickers": ["BBB", "AAA"], "representative": "AAA", "avg_return": 0.123}],
        "cluster_cuts": {"1": {"clusters": [{"tickers": ["AAA", "BBB"], "representative": "AAA"}]}},
    }
    original = copy.deepcopy(result)
    ranked = with_trading_representatives(result, snapshot, "most_traded")
    assert ranked["clusters"][0]["representative"] == "BBB"
    assert ranked["cluster_cuts"]["1"]["clusters"][0]["representative"] == "BBB"
    assert ranked["clusters"][0]["avg_return"] == 0.123
    assert result == original
    correlated = with_trading_representatives(result, snapshot, "correlation")
    assert correlated["clusters"] == original["clusters"]
    assert correlated["representative_volume"] == ranked["representative_volume"]


def test_split_adjustment_is_invariant_and_future_days_are_excluded(tmp_path):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    dates = pd.bdate_range("2025-01-01", periods=100)
    close = np.full(100, 10.0)
    volume = np.full(100, 100.0)
    close[:50] /= 4
    volume[:50] *= 4
    volume[64:] = 1e9
    write_prices(tmp_path, "AAA", dates=dates, close=close, volume=volume)
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", "2025-03-31")
    assert snapshot["as_of"] == "2025-03-31"
    assert snapshot["sessions"][-1] == "2025-03-31"
    assert snapshot["observations"]["AAA"]["value"] == 1_000


@pytest.mark.parametrize("bad_volume", [0, np.nan, np.inf, "bad"])
def test_ambiguous_or_invalid_volume_never_ranks(tmp_path, bad_volume):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    volume = [100] * 70
    volume[-1] = bad_volume
    write_prices(tmp_path, "AAA", volume=volume)
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", "2025-04-30")
    row = snapshot["observations"]["AAA"]
    assert row["status"] == "invalid_volume"
    assert row["value"] is None
    assert row["daily_dollar_volume"] is None


@pytest.mark.parametrize("field", ["close", "volume"])
@pytest.mark.parametrize("bad_values", [True, "true", [100] * 69 + [True]], ids=["boolean", "lowercase", "mixed"])
def test_boolean_observations_never_rank(tmp_path, field, bad_values):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot, with_trading_representatives

    write_prices(tmp_path, "AAA", **{field: bad_values})
    write_prices(tmp_path, "BBB", close=1, volume=5)
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA", "BBB"], "yfinance", "2025-04-30")
    row = snapshot["observations"]["AAA"]
    assert row["status"] == ("invalid_volume" if field == "volume" else "invalid_prices")
    assert row["value"] is None
    assert row["daily_dollar_volume"] is None
    result = {"clusters": [{"tickers": ["AAA", "BBB"], "representative": "AAA"}]}
    assert with_trading_representatives(result, snapshot, "most_traded")["clusters"][0]["representative"] == "BBB"


def test_common_sessions_do_not_hide_stale_or_missing_days(tmp_path):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    dates = pd.bdate_range("2025-01-01", periods=70)
    write_prices(tmp_path, "AAA", dates=dates)
    write_prices(tmp_path, "BBB", dates=dates[:-1], volume=1e9)
    write_prices(tmp_path, "CCC", dates=dates.delete(-5), volume=1e9)
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA", "BBB", "CCC"], "yfinance", "2025-04-30")
    assert snapshot["observations"]["AAA"]["status"] == "available"
    assert snapshot["observations"]["BBB"]["status"] == "missing_sessions"
    assert snapshot["observations"]["CCC"]["status"] == "missing_sessions"


def test_missing_volume_and_short_history_are_explicit(tmp_path):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    path = write_prices(tmp_path, "AAA", dates=pd.bdate_range("2025-01-01", periods=59))
    frame = pd.read_csv(path).drop(columns="Volume")
    frame.to_csv(path, index=False)
    _write_ticker_manifest(str(path), "AAA", "yfinance", "1990-01-01", "USD")
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", "2025-04-30")
    assert snapshot["observations"]["AAA"]["value"] is None
    assert snapshot["observations"]["AAA"]["status"] == "missing_volume"


def test_manifest_provider_and_currency_are_required(tmp_path):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    path = write_prices(tmp_path, "AAA")
    _write_ticker_manifest(str(path), "AAA", "yfinance", "1990-01-01", "EUR")
    with pytest.raises(ValueError, match="USD"):
        trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", "2025-04-30")


def test_ties_are_lexical_missing_members_are_not_zero(tmp_path):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot, with_trading_representatives

    for ticker in ["AAA", "BBB", "CCC"]:
        write_prices(tmp_path, ticker, volume=0 if ticker == "CCC" else 100)
    snapshot = trading_activity_snapshot(str(tmp_path), ["BBB", "CCC", "AAA"], "yfinance", "2025-04-30")
    result = {"clusters": [{"tickers": ["BBB", "CCC", "AAA"], "representative": "BBB"}], "cluster_cuts": {}}
    assert with_trading_representatives(result, snapshot, "most_traded")["clusters"][0]["representative"] == "AAA"
    result["clusters"][0]["tickers"] = ["CCC"]
    assert with_trading_representatives(result, snapshot, "most_traded")["clusters"][0]["representative"] is None


@pytest.mark.parametrize(
    "dates",
    [
        ["2025-02-30"],
        ["2025-01-04"],
        ["2025-01-02", "2025-01-01"],
        ["2025-01-01", "2025-01-01"],
    ],
)
def test_invalid_dates_do_not_create_synthetic_sessions(tmp_path, dates):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    write_prices(tmp_path, "AAA", dates=dates)
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", "2025-04-30")
    assert snapshot["sessions"] == []
    assert snapshot["as_of"] is None
    assert snapshot["observations"]["AAA"]["status"] == "invalid_dates"


@pytest.mark.parametrize("close", [0, np.nan, "bad", 1e308])
def test_invalid_or_overflowing_dollar_values_never_rank(tmp_path, close):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    write_prices(tmp_path, "AAA", close=close)
    snapshot = trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", "2025-04-30")
    assert snapshot["observations"]["AAA"]["status"] == "invalid_prices"


@pytest.mark.parametrize("field,value", [("data_source", "sharadar"), ("ticker", "BBB"), ("csv_sha256", "0" * 64)])
def test_mismatched_artifact_identity_fails_closed(tmp_path, field, value):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    path = write_prices(tmp_path, "AAA")
    manifest = path.with_suffix(".csv.manifest.json")
    record = json.loads(manifest.read_text())
    record[field] = value
    manifest.write_text(json.dumps(record))
    with pytest.raises(ValueError):
        trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", "2025-04-30")


def test_insufficient_history_and_empty_cutoff_do_not_rank(tmp_path):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    write_prices(tmp_path, "AAA", dates=pd.bdate_range("2025-01-01", periods=59))
    for end in ["2025-04-30", "2024-01-01"]:
        snapshot = trading_activity_snapshot(str(tmp_path), ["AAA"], "yfinance", end)
        assert snapshot["observations"]["AAA"]["status"] == "insufficient_history"


@pytest.mark.parametrize("tickers", [[], ["AAA", "AAA"], [f"X{i}" for i in range(251)]])
def test_invalid_cohort_is_rejected_before_file_access(tmp_path, tickers):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot

    with pytest.raises(ValueError, match="unique tickers"):
        trading_activity_snapshot(str(tmp_path), tickers, "yfinance", "2025-04-30")
