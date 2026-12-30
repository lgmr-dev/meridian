from __future__ import annotations

import hashlib
import json
import os
import socket
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from server.features.retirement.engine import TickerWeight, _monthly_price_returns, load_data, load_nominal_returns
from server.features.strategy.backtest import BacktestConfig, BacktestEngine, BacktestInputError, load_backtest_data
from server.platform.market_data.downloads import (
    _load_monthly_price_levels,
    _monthly_price_levels,
    _validate_cached_ticker_artifact,
    _write_ticker_manifest,
    download_ticker,
)


@pytest.fixture(autouse=True)
def offline(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))

    def reject_network(*_args, **_kwargs):
        pytest.fail("Synthetic Yahoo test attempted network access")

    monkeypatch.setattr(socket.socket, "connect", reject_network)


def yahoo_frame(noise: float = -0.00002) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "Close": [100.0999984741211] * 5,
            "Adj Close": [50.04999923706055, 50.04999923706055 + noise, 50.55, 50.55, 50.55002],
            "Dividends": [0.0, 0.0, 0.5, 0.0, 0.0],
            "Volume": [100_000] * 5,
        },
        index=pd.DatetimeIndex(["2020-01-31", "2020-02-28", "2020-03-16", "2020-03-31", "2020-04-30"], name="Date"),
    )


def install_yahoo(monkeypatch, frame: pd.DataFrame) -> list[dict]:
    calls = []

    def download(_ticker, **kwargs):
        calls.append(kwargs)
        return frame.copy()

    monkeypatch.setitem(
        sys.modules,
        "yfinance",
        SimpleNamespace(
            download=download,
            Ticker=lambda _ticker: SimpleNamespace(get_history_metadata=lambda: {"currency": "USD"}),
        ),
    )
    return calls


def write_cpi(root: Path) -> None:
    pd.DataFrame({"Date": pd.date_range("2020-01-31", periods=4, freq="ME"), "CPI": 100.0}).to_csv(
        root / "inflation.csv", index=False
    )


@pytest.mark.parametrize("noise", [-0.00002, 0.00002], ids=["negative-gap", "positive-gap"])
def test_yahoo_zero_event_months_ignore_adjustment_noise(tmp_path, monkeypatch, noise):
    frame = yahoo_frame(noise)
    install_yahoo(monkeypatch, frame)
    path = download_ticker("TEST", str(tmp_path))
    write_cpi(tmp_path)

    total, price, _ = load_backtest_data(str(tmp_path), ["TEST"])

    assert abs(total.loc["2020-02-29", "TEST"]) > 1e-7
    for month in ("2020-02-29", "2020-04-30"):
        assert total.loc[month, "TEST"] == price.loc[month, "TEST"]
    levels = _load_monthly_price_levels(path, "TEST", require_close=True)
    expected = _monthly_price_returns(levels["Adj Close"], "TEST", "total")
    pd.testing.assert_series_equal(total["TEST"], expected)
    optimized, _ = load_data(str(tmp_path), ["TEST"])
    explored = load_nominal_returns(str(tmp_path), ["TEST"])
    pd.testing.assert_frame_equal(optimized, total)
    pd.testing.assert_frame_equal(explored, total)


@pytest.mark.parametrize("event_column", ["Dividends", "Capital Gains"])
def test_yahoo_midmonth_distribution_retains_positive_implied_income(tmp_path, monkeypatch, event_column):
    frame = yahoo_frame(noise=0.0)
    frame.loc["2020-04-30", "Adj Close"] = 50.55
    if event_column == "Capital Gains":
        frame[event_column] = frame["Dividends"]
        frame["Dividends"] = 0.0
    install_yahoo(monkeypatch, frame)
    download_ticker("TEST", str(tmp_path))
    write_cpi(tmp_path)

    total, price, _ = load_backtest_data(str(tmp_path), ["TEST"])

    assert price.loc["2020-03-31", "TEST"] == 0.0
    assert total.loc["2020-03-31", "TEST"] - price.loc["2020-03-31", "TEST"] == pytest.approx(
        50.55 / 50.04999923706055 - 1.0, abs=1e-15
    )


def test_yahoo_event_month_with_provably_negative_income_still_fails(tmp_path, monkeypatch):
    frame = yahoo_frame(noise=0.0)
    frame.loc["2020-03-16":, "Adj Close"] = 49.0
    install_yahoo(monkeypatch, frame)
    download_ticker("TEST", str(tmp_path))
    write_cpi(tmp_path)

    with pytest.raises(
        BacktestInputError,
        match="histories are inconsistent for TEST at 2020-03; refresh data or change provider",
    ):
        load_backtest_data(str(tmp_path), ["TEST"])


def test_yahoo_legacy_cache_without_actions_is_rejected_and_redownloaded(tmp_path, monkeypatch):
    path = tmp_path / "cache" / "yahoo" / "TEST.csv"
    path.parent.mkdir(parents=True)
    yahoo_frame().drop(columns="Dividends").to_csv(path)
    _write_ticker_manifest(str(path), "TEST", "yfinance", "1990-01-01", "USD")
    calls = install_yahoo(monkeypatch, yahoo_frame())
    write_cpi(tmp_path)

    with pytest.raises(ValueError, match="Dividends"):
        _validate_cached_ticker_artifact(str(path), "TEST", "yfinance", "1990-01-01")
    with pytest.raises(ValueError, match="Dividends"):
        load_backtest_data(str(tmp_path), ["TEST"])
    download_ticker("TEST", str(tmp_path))
    download_ticker("TEST", str(tmp_path))

    assert len(calls) == 1
    assert calls[0]["actions"] is True
    assert calls[0]["auto_adjust"] is False
    assert "Dividends" in pd.read_csv(path).columns
    manifest = json.loads(Path(f"{path}.manifest.json").read_text(encoding="utf-8"))
    assert manifest["csv_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.mark.parametrize(
    ("event_column", "invalid"),
    [
        ("Dividends", np.inf),
        ("Dividends", True),
        ("Dividends", -0.5),
        ("Capital Gains", np.nan),
        ("Capital Gains", np.inf),
    ],
)
def test_yahoo_invalid_action_cannot_replace_cached_generation(tmp_path, monkeypatch, event_column, invalid):
    install_yahoo(monkeypatch, yahoo_frame())
    path = Path(download_ticker("TEST", str(tmp_path)))
    previous = path.read_bytes()
    manifest_path = Path(f"{path}.manifest.json")
    previous_manifest = manifest_path.read_bytes()
    invalid_frame = yahoo_frame()
    invalid_frame[event_column] = pd.Series([0.0, invalid, 0.5, 0.0, 0.0], index=invalid_frame.index, dtype=object)
    install_yahoo(monkeypatch, invalid_frame)
    written_at = path.stat().st_mtime - 40 * 86400
    os.utime(path, (written_at, written_at))

    with pytest.raises(ValueError, match=event_column):
        download_ticker("TEST", str(tmp_path))

    assert path.read_bytes() == previous
    assert manifest_path.read_bytes() == previous_manifest


def test_yahoo_actions_are_hash_bound(tmp_path, monkeypatch):
    install_yahoo(monkeypatch, yahoo_frame())
    path = Path(download_ticker("TEST", str(tmp_path)))
    frame = pd.read_csv(path)
    frame["Dividends"] = 0.0
    frame.to_csv(path, index=False)

    with pytest.raises(ValueError, match="bytes do not match"):
        _validate_cached_ticker_artifact(str(path), "TEST", "yfinance", "1990-01-01")


def test_yahoo_missing_actions_fail_before_publication(tmp_path, monkeypatch):
    install_yahoo(monkeypatch, yahoo_frame().drop(columns="Dividends"))

    with pytest.raises(ValueError, match="official 'Dividends' column; found none"):
        download_ticker("TEST", str(tmp_path))

    assert not (tmp_path / "cache" / "yahoo" / "TEST.csv").exists()


@pytest.mark.parametrize("event_column", ["Dividends", "Capital Gains"])
def test_yahoo_rehashed_invalid_action_cache_is_rejected(tmp_path, monkeypatch, event_column):
    install_yahoo(monkeypatch, yahoo_frame())
    path = Path(download_ticker("TEST", str(tmp_path)))
    frame = pd.read_csv(path)
    frame[event_column] = "True"
    frame.to_csv(path, index=False)
    _write_ticker_manifest(str(path), "TEST", "yfinance", "1990-01-01", "USD")

    with pytest.raises(ValueError, match=event_column):
        _validate_cached_ticker_artifact(str(path), "TEST", "yfinance", "1990-01-01")


def test_yahoo_multiindex_and_multiple_tickers_preserve_action_alignment(tmp_path, monkeypatch):
    for ticker, noise in (("AAA", -0.00002), ("BBB", 0.00002)):
        frame = yahoo_frame(noise)
        frame.columns = pd.MultiIndex.from_product([frame.columns, [ticker]])
        install_yahoo(monkeypatch, frame)
        download_ticker(ticker, str(tmp_path))
    write_cpi(tmp_path)

    total, price, _ = load_backtest_data(str(tmp_path), ["AAA", "BBB"])

    assert list(total.columns) == ["AAA", "BBB"]
    assert (total.loc["2020-02-29"] == price.loc["2020-02-29"]).all()
    assert (total.loc["2020-03-31"] > price.loc["2020-03-31"]).all()


def test_yahoo_action_month_mask_excludes_current_month_and_keeps_first_level():
    frame = yahoo_frame().reset_index()

    monthly = _monthly_price_levels(
        frame, "TEST", require_close=True, require_dividends=True, as_of=pd.Timestamp("2020-04-20")
    )
    single = _monthly_price_levels(
        frame.iloc[:1], "TEST", require_close=True, require_dividends=True, as_of=pd.Timestamp("2020-04-20")
    )

    assert monthly.index.tolist() == list(pd.date_range("2020-01-31", periods=3, freq="ME"))
    assert monthly["Has Distribution"].tolist() == [False, False, True]
    assert single["Has Distribution"].tolist() == [False]
    with pytest.raises(ValueError, match="no price observations"):
        _monthly_price_levels(frame.iloc[:0], "TEST", require_close=True, require_dividends=True)


def test_yahoo_actions_survive_snapshot_and_change_provenance(tmp_path, monkeypatch):
    from server.features.strategy.provenance import _copy_strategy_data_artifacts, _strategy_data_snapshot

    install_yahoo(monkeypatch, yahoo_frame())
    source = Path(download_ticker("TEST", str(tmp_path)))
    write_cpi(tmp_path)
    snapshot_root = tmp_path / "snapshot"
    _copy_strategy_data_artifacts(tmp_path, snapshot_root, ["TEST"], "yfinance", "USD")
    snapshot_path = snapshot_root / "cache" / "yahoo" / "TEST.csv"
    before = _strategy_data_snapshot(["TEST"], "yfinance", "USD", data_dir=snapshot_root)
    assert snapshot_path.read_bytes() == source.read_bytes()

    frame = pd.read_csv(source)
    frame["Dividends"] = 0.0
    frame.to_csv(source, index=False)
    _write_ticker_manifest(str(source), "TEST", "yfinance", "1990-01-01", "USD")
    after = _strategy_data_snapshot(["TEST"], "yfinance", "USD", data_dir=tmp_path)

    assert before["sha256"] != after["sha256"]
    assert before == _strategy_data_snapshot(["TEST"], "yfinance", "USD", data_dir=snapshot_root)
    total, price, _ = load_backtest_data(str(snapshot_root), ["TEST"])
    assert total.loc["2020-03-31", "TEST"] > price.loc["2020-03-31", "TEST"]


def test_yahoo_backtest_completes_with_only_event_month_income(tmp_path, monkeypatch):
    frame = yahoo_frame()
    install_yahoo(monkeypatch, frame)
    download_ticker("TEST", str(tmp_path))
    write_cpi(tmp_path)
    config = BacktestConfig(initial_amount=1000.0, weights=[TickerWeight("TEST", 1.0)], rebalance_spread_pct=0.0)

    messages = list(BacktestEngine(str(tmp_path)).run(config))

    result = next(message["data"] for message in messages if message["type"] == "result")
    assert result["wealth_nominal"][-1] == pytest.approx(1000.0 * 50.55002 / 50.04999923706055, abs=0.01)
    february_wealth = 1000.0 * frame["Adj Close"].iloc[1] / frame["Adj Close"].iloc[0]
    march_income = february_wealth * (50.55 / frame["Adj Close"].iloc[1] - 1.0)
    assert result["annual_income"][0]["income"] == round(march_income, 2)


def test_yahoo_zero_income_and_event_income_receive_same_eur_transform(tmp_path, monkeypatch):
    install_yahoo(monkeypatch, yahoo_frame())
    download_ticker("TEST", str(tmp_path))
    write_cpi(tmp_path)
    dates = pd.date_range("2020-01-31", periods=4, freq="ME")
    macro = tmp_path / "cache" / "inflation"
    macro.mkdir(parents=True)
    pd.DataFrame({"Date": dates, "USD_PER_EUR": [1.0, 1.1, 1.2, 1.3]}).to_csv(
        macro / "eurusd_month_end_history.csv", index=False
    )
    pd.DataFrame({"Date": dates, "HICP": [100.0, 100.1, 100.2, 100.3]}).to_csv(macro / "hicp_history.csv", index=False)

    usd_total, usd_price, _ = load_backtest_data(str(tmp_path), ["TEST"])
    eur_total, eur_price, _ = load_backtest_data(str(tmp_path), ["TEST"], denomination="EUR")

    assert eur_total.loc["2020-02-29", "TEST"] == eur_price.loc["2020-02-29", "TEST"]
    assert eur_total.loc["2020-04-30", "TEST"] == eur_price.loc["2020-04-30", "TEST"]
    assert eur_total.loc["2020-03-31", "TEST"] - eur_price.loc["2020-03-31", "TEST"] == pytest.approx(
        (usd_total.loc["2020-03-31", "TEST"] - usd_price.loc["2020-03-31", "TEST"]) * 1.1 / 1.2
    )


def test_yahoo_actions_follow_effective_provider_for_fii(tmp_path, monkeypatch):
    calls = install_yahoo(monkeypatch, yahoo_frame())
    download_ticker("ABCD11.SA", str(tmp_path), data_source="sharadar")
    write_cpi(tmp_path)

    total, price, _ = load_backtest_data(str(tmp_path), ["ABCD11.SA"], data_source="sharadar")

    assert calls[0]["actions"] is True
    assert total.loc["2020-02-29", "ABCD11.SA"] == price.loc["2020-02-29", "ABCD11.SA"]
