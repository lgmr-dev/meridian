import hashlib
import json
import os
import time
from pathlib import Path
from types import MappingProxyType, SimpleNamespace
from unittest.mock import MagicMock, patch

import numpy as np
import pandas as pd
import pytest

import server.platform.market_data.downloads as downloads_module
from server.features.retirement.engine import (
    GlidePathConfig,
    GoalRetirement,
    GoalSavings,
    MonteCarloEngine,
    SimulationConfig,
    TaxConfig,
    TickerWeight,
    load_data,
)
from server.features.strategy.backtest import _simulate_portfolio, load_backtest_data
from server.platform.market_data.downloads import (
    _ticker_csv_path,
    _ticker_csv_write_path,
    _validate_cached_ticker_artifact,
    _write_ticker_manifest,
    download_ticker,
)
from server.platform.market_data.provider import PriceTable
from tests.market_fixture import PLUGIN, MarketFixture, stock_meta


def _valid_price_frame(start="2024-01-31", periods=3):
    dates = pd.date_range(start, periods=periods, freq="ME")
    adjusted = np.linspace(100.0, 102.0, periods)
    return pd.DataFrame({"Date": dates, "Close": adjusted, "Adj Close": adjusted})


def _write_price_artifact(path, frame=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    (frame if frame is not None else _valid_price_frame()).to_csv(path, index=False)


class StubPrices:
    provider_id = "sharadar"
    provider_plugin = dict(PLUGIN)

    def __init__(self, frame=None, currency="USD"):
        self.frame = _valid_price_frame() if frame is None else frame
        self.currency = currency
        self.calls = []

    def prices(self, ticker, start, *, force_refresh):
        self.calls.append((ticker, start, force_refresh))
        return PriceTable(frame=self.frame.set_index("Date"), price_currency=self.currency)


class TestPriceCSVPath:
    def test_sharadar_path_resolves_to_cache_subdir(self, tmp_path):
        sharadar_dir = tmp_path / "cache" / "sharadar"
        sharadar_dir.mkdir(parents=True)
        csv_path = sharadar_dir / "SPY.csv"
        csv_path.write_text("Date,Close\n2024-01-31,500\n")

        result = _ticker_csv_path(str(tmp_path), "SPY", "sharadar")
        assert result == str(csv_path)

    def test_sharadar_path_falls_back_to_legacy(self, tmp_path):
        legacy_csv = tmp_path / "SPY.csv"
        legacy_csv.write_text("Date,Close\n2024-01-31,500\n")

        result = _ticker_csv_path(str(tmp_path), "SPY", "sharadar")
        assert result == str(legacy_csv)

    def test_sharadar_path_defaults_to_new_location_when_neither_exists(self, tmp_path):
        result = _ticker_csv_path(str(tmp_path), "SPY", "sharadar")
        expected = os.path.join(str(tmp_path), "cache", "sharadar", "SPY.csv")
        assert result == expected

    def test_sharadar_write_path(self, tmp_path):
        result = _ticker_csv_write_path(str(tmp_path), "SPY", "sharadar")
        expected = os.path.join(str(tmp_path), "cache", "sharadar", "SPY.csv")
        assert result == expected
        assert os.path.isdir(os.path.join(str(tmp_path), "cache", "sharadar"))

    @pytest.mark.parametrize("ticker", ["../../outside", "A" * 21])
    def test_cache_paths_reject_unsafe_tickers(self, tmp_path, ticker):
        with pytest.raises(ValueError, match="ticker"):
            _ticker_csv_path(str(tmp_path), ticker, "yfinance")
        with pytest.raises(ValueError, match="ticker"):
            _ticker_csv_write_path(str(tmp_path), ticker, "yfinance")

    def test_cache_paths_reject_unknown_provider(self, tmp_path):
        with pytest.raises(ValueError, match="data_source"):
            _ticker_csv_path(str(tmp_path), "SPY", "unknown")
        with pytest.raises(ValueError, match="data_source"):
            _ticker_csv_write_path(str(tmp_path), "SPY", "unknown")


class TestLoadDataSharadar:
    def test_load_data_from_sharadar_csvs(self, sharadar_temp_data_dir):
        nominal_returns, cpi = load_data(sharadar_temp_data_dir, ["SPY", "GLD", "EFA"], "sharadar")

        assert isinstance(nominal_returns, pd.DataFrame)
        assert isinstance(cpi, pd.Series)
        assert list(nominal_returns.columns) == ["SPY", "GLD", "EFA"]
        assert nominal_returns.index.equals(cpi.index)
        assert not nominal_returns.isna().any().any()
        assert not cpi.isna().any()
        assert len(nominal_returns) > 0

    def test_load_data_sharadar_missing_csv_raises(self, sharadar_temp_data_dir):
        with pytest.raises(FileNotFoundError):
            load_data(sharadar_temp_data_dir, ["SPY", "MISSING"], "sharadar")

    def test_load_data_index_is_month_end(self, sharadar_temp_data_dir):
        nominal_returns, cpi = load_data(sharadar_temp_data_dir, ["SPY", "GLD", "EFA"], "sharadar")
        for ts in nominal_returns.index:
            assert ts.is_month_end, f"{ts} is not a month-end date"


class TestDownloadTickerSharadar:
    def test_fii_always_uses_yfinance(self, tmp_path):
        mock_provider = StubPrices()

        mock_yf = MagicMock()
        mock_hist = pd.DataFrame(
            {
                "Open": [10],
                "High": [11],
                "Low": [9],
                "Close": [10.5],
                "Adj Close": [10.5],
                "Volume": [1000],
                "Dividends": [0.0],
            },
            index=pd.DatetimeIndex(["2024-01-02"]),
        )
        mock_yf.download.return_value = mock_hist
        mock_yf.Ticker.return_value.get_history_metadata.return_value = {"currency": "BRL"}

        with patch.dict("sys.modules", {"yfinance": mock_yf}):
            try:
                download_ticker(
                    "HGLG11.SA",
                    str(tmp_path),
                    data_source="sharadar",
                    provider=mock_provider,
                )
            except (ImportError, ValueError, Exception):
                pass

        assert mock_provider.calls == []

    def test_fresh_cache_skips_download(self, tmp_path):
        sharadar_dir = tmp_path / "cache" / "sharadar"
        sharadar_dir.mkdir(parents=True)
        csv_path = sharadar_dir / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        os.utime(str(csv_path), None)

        mock_provider = StubPrices()

        result = download_ticker(
            "SPY",
            str(tmp_path),
            data_source="sharadar",
            provider=mock_provider,
        )

        assert mock_provider.calls == []
        assert result == str(csv_path)

    def test_cache_manifest_rejects_boolean_schema_version(self, tmp_path):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        manifest_path = Path(f"{csv_path}.manifest.json")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["schema_version"] = True
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        with pytest.raises(ValueError, match="unsupported schema version"):
            _validate_cached_ticker_artifact(str(csv_path), "SPY", "sharadar", "1990-01-01")

    def test_legacy_cache_manifest_without_bound_currency_is_rejected(self, tmp_path):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        manifest_path = Path(f"{csv_path}.manifest.json")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["schema_version"] = 1
        manifest.pop("price_currency")
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        with pytest.raises(ValueError, match="unsupported schema version"):
            _validate_cached_ticker_artifact(str(csv_path), "SPY", "sharadar", "1990-01-01")

    def test_cache_manifest_rejects_malformed_price_currency(self, tmp_path):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        manifest_path = Path(f"{csv_path}.manifest.json")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["price_currency"] = "US$"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        with pytest.raises(ValueError, match="source currency is invalid"):
            _validate_cached_ticker_artifact(str(csv_path), "SPY", "sharadar", "1990-01-01")

    def test_yfinance_quote_currency_is_bound_to_published_bytes(self, tmp_path):
        mock_yf = MagicMock()
        frame = _valid_price_frame()
        frame["Dividends"] = 0.0
        frame = frame.set_index("Date")
        mock_yf.download.return_value = frame
        mock_yf.Ticker.return_value.get_history_metadata.return_value = {"currency": "DKK"}

        with patch.dict("sys.modules", {"yfinance": mock_yf}):
            path = download_ticker("NOVO-B.CO", str(tmp_path))

        manifest = json.loads(Path(f"{path}.manifest.json").read_text(encoding="utf-8"))
        assert manifest["schema_version"] == 2
        assert manifest["price_currency"] == "DKK"
        assert manifest["csv_sha256"] == hashlib.sha256(Path(path).read_bytes()).hexdigest()

    def test_yfinance_download_accepts_the_metadata_mapping_and_an_unfinished_session(self, tmp_path):
        today = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize()
        complete = _valid_price_frame(periods=1).assign(Dividends=0.0).set_index("Date")
        complete.index = pd.DatetimeIndex([today - pd.offsets.MonthEnd(1)])
        unfinished = complete.assign(**{"Close": np.nan, "Adj Close": np.nan})
        mock_yf = MagicMock()
        mock_yf.Ticker.return_value.get_history_metadata.return_value = MappingProxyType({"currency": "EUR"})

        with patch.dict("sys.modules", {"yfinance": mock_yf}):
            mock_yf.download.return_value = pd.concat([complete, unfinished.set_axis([today])])
            path = download_ticker("SYNTH", str(tmp_path))
            assert pd.read_csv(path)["Close"].tolist() == complete["Close"].tolist()

            mock_yf.download.return_value = pd.concat([complete.set_axis([today]), unfinished.set_axis([today])])
            with pytest.raises(ValueError, match="duplicate price date"):
                download_ticker("TWICE", str(tmp_path))

            mock_yf.download.return_value = unfinished
            with pytest.raises(ValueError, match="Non-finite"):
                download_ticker("LATE", str(tmp_path))

    def test_yfinance_missing_quote_currency_fails_before_publish(self, tmp_path):
        mock_yf = MagicMock()
        mock_yf.download.return_value = _valid_price_frame().assign(Dividends=0.0).set_index("Date")
        mock_yf.Ticker.return_value.get_history_metadata.return_value = {}

        with (
            patch.dict("sys.modules", {"yfinance": mock_yf}),
            pytest.raises(ValueError, match="source currency is unavailable"),
        ):
            download_ticker("MYSTERY", str(tmp_path))

        path = Path(_ticker_csv_write_path(str(tmp_path), "MYSTERY", "yfinance"))
        assert not path.exists()
        assert not Path(f"{path}.manifest.json").exists()

    def test_sharadar_non_usd_quote_currency_is_bound_and_rejected_by_strategy(self, tmp_path):
        mock_provider = StubPrices(currency="DKK")

        path = download_ticker(
            "NOVO",
            str(tmp_path),
            data_source="sharadar",
            provider=mock_provider,
        )
        manifest = json.loads(Path(f"{path}.manifest.json").read_text(encoding="utf-8"))
        assert manifest["price_currency"] == "DKK"

        inflation_dir = tmp_path / "cache" / "inflation"
        inflation_dir.mkdir(parents=True)
        dates = pd.date_range("2024-01-31", periods=3, freq="ME")
        pd.DataFrame({"Date": dates, "CPI": [100.0, 100.1, 100.2]}).to_csv(
            inflation_dir / "inflation.csv",
            index=False,
        )

        with pytest.raises(ValueError, match="NOVO.*DKK"):
            load_data(str(tmp_path), ["NOVO"], data_source="sharadar", denomination="USD")

    def test_stale_cache_triggers_download(self, tmp_path):
        sharadar_dir = tmp_path / "cache" / "sharadar"
        sharadar_dir.mkdir(parents=True)
        csv_path = sharadar_dir / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        old_time = time.time() - 40 * 86400
        os.utime(str(csv_path), (old_time, old_time))

        mock_provider = StubPrices()

        download_ticker(
            "SPY",
            str(tmp_path),
            data_source="sharadar",
            provider=mock_provider,
            max_age_hours=24.0,
        )

        assert len(mock_provider.calls) == 1

    @pytest.mark.parametrize(
        ("written_at", "last_row", "now", "refreshed"),
        [
            ("2026-11-03T09:00:00Z", "2026-10-30", "2026-11-20T12:00:00Z", False),
            ("2026-11-01T07:00:00Z", "2026-10-29", "2026-11-20T12:00:00Z", True),
            ("2026-11-01T05:00:00Z", "2026-10-30", "2026-11-20T12:00:00Z", True),
            ("2026-10-31T15:00:00Z", "2026-10-30", "2026-11-20T12:00:00Z", True),
            ("2026-10-31T23:30:00Z", "2026-10-29", "2026-11-01T09:00:00Z", True),
            ("2026-10-30T22:30:00Z", "2026-10-29", "2026-10-31T09:00:00Z", False),
        ],
        ids=[
            "after-october-settled",
            "october-close-missing",
            "before-settle-margin",
            "during-october",
            "hours-before-the-month-changed",
            "hours-ago-in-the-same-month",
        ],
    )
    def test_cache_written_after_month_end_is_reused_until_next_month(
        self, tmp_path, monkeypatch, written_at, last_row, now, refreshed
    ):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        dates = pd.to_datetime(["2026-08-31", "2026-09-30", last_row])
        _write_price_artifact(
            csv_path, pd.DataFrame({"Date": dates, "Close": [100.0, 101.0, 102.0], "Adj Close": [100.0, 101.0, 102.0]})
        )
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        written = pd.Timestamp(written_at).timestamp()
        os.utime(csv_path, (written, written))
        monkeypatch.setattr(downloads_module, "time", SimpleNamespace(time=lambda: pd.Timestamp(now).timestamp()))
        mock_provider = StubPrices()

        download_ticker("SPY", str(tmp_path), data_source="sharadar", provider=mock_provider)

        assert bool(mock_provider.calls) is refreshed

    def test_no_provider_fails_instead_of_crossing_data_sources(self, tmp_path):
        mock_yf = MagicMock()
        mock_yf.download.return_value = pd.DataFrame()

        with (
            patch.dict("sys.modules", {"yfinance": mock_yf}),
            pytest.raises(ValueError, match="requires its configured provider"),
        ):
            download_ticker(
                "SPY",
                str(tmp_path),
                data_source="sharadar",
                provider=None,
            )
        mock_yf.download.assert_not_called()

    @pytest.mark.parametrize(
        "invalid_frame",
        [
            pd.DataFrame({"Date": pd.date_range("2024-01-31", periods=3, freq="ME"), "Close": [100.0, 101.0, 102.0]}),
            pd.DataFrame(
                {
                    "Date": pd.to_datetime(["2024-01-31", "2024-03-31", "2024-04-30"]),
                    "Close": [100.0, 102.0, 103.0],
                    "Adj Close": [100.0, 102.0, 103.0],
                }
            ),
            pd.DataFrame(
                {
                    "Date": pd.date_range("2024-01-31", periods=3, freq="ME"),
                    "Close": [100.0, 101.0, 102.0],
                    "Adj Close": [100.0, np.nan, 102.0],
                }
            ),
            pd.DataFrame(
                {
                    "Date": pd.date_range("2024-01-31", periods=3, freq="ME"),
                    "Close": [100.0, 101.0, 102.0],
                    "Adj Close": [100.0, 0.0, 102.0],
                }
            ),
        ],
        ids=["close-only", "missing-month", "non-finite", "non-positive"],
    )
    def test_fresh_invalid_cache_is_replaced(self, tmp_path, invalid_frame):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path, invalid_frame)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        mock_provider = StubPrices()

        result = download_ticker("SPY", str(tmp_path), data_source="sharadar", provider=mock_provider)

        assert result == str(csv_path)
        assert len(mock_provider.calls) == 1
        assert "Adj Close" in pd.read_csv(csv_path).columns

    def test_fresh_cache_requested_from_later_start_is_replaced(self, tmp_path):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "2020-01-01", "USD", PLUGIN)
        mock_provider = StubPrices()

        download_ticker(
            "SPY",
            str(tmp_path),
            start="1990-01-01",
            data_source="sharadar",
            provider=mock_provider,
        )

        assert len(mock_provider.calls) == 1
        assert mock_provider.calls == [("SPY", "1990-01-01", True)]

    def test_fresh_cache_with_earlier_query_identity_does_not_infer_listing_start(self, tmp_path):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path, _valid_price_frame(start="2024-01-31"))
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        mock_provider = StubPrices()

        download_ticker(
            "SPY",
            str(tmp_path),
            start="2000-01-01",
            data_source="sharadar",
            provider=mock_provider,
        )

        assert mock_provider.calls == []

    def test_fresh_cache_hash_mismatch_is_replaced(self, tmp_path):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        csv_path.write_text(csv_path.read_text() + "\n", encoding="utf-8")
        mock_provider = StubPrices()

        download_ticker("SPY", str(tmp_path), data_source="sharadar", provider=mock_provider)

        assert len(mock_provider.calls) == 1

    def test_invalid_provider_refresh_cannot_replace_previous_cache_generation(self, tmp_path):
        csv_path = tmp_path / "cache" / "sharadar" / "SPY.csv"
        _write_price_artifact(csv_path)
        _write_ticker_manifest(str(csv_path), "SPY", "sharadar", "1990-01-01", "USD", PLUGIN)
        previous_csv = csv_path.read_bytes()
        manifest_path = Path(f"{csv_path}.manifest.json")
        previous_manifest = manifest_path.read_bytes()
        stale_time = time.time() - 48 * 3600
        os.utime(csv_path, (stale_time, stale_time))

        mock_provider = StubPrices(
            pd.DataFrame(
                {
                    "Date": pd.to_datetime(["2024-01-31", "2024-03-31"]),
                    "Close": [100.0, 102.0],
                    "Adj Close": [100.0, 102.0],
                }
            )
        )

        with pytest.raises(ValueError, match="Missing SPY price observation at 2024-02"):
            download_ticker(
                "SPY",
                str(tmp_path),
                data_source="sharadar",
                provider=mock_provider,
            )

        assert csv_path.read_bytes() == previous_csv
        assert manifest_path.read_bytes() == previous_manifest
        assert not list(csv_path.parent.glob(".SPY.stage.*"))
        assert [force for _ticker, _start, force in mock_provider.calls] == [True]


class TestSimulationPipeline:
    def test_mc_simulation_with_sharadar_data(self, sharadar_temp_data_dir):
        nominal_returns, cpi = load_data(sharadar_temp_data_dir, ["SPY", "GLD", "EFA"], "sharadar")

        config = SimulationConfig(
            initial_wealth=600_000,
            simulation_years=10,
            display_years=10,
            n_simulations=50,
            block_min_months=6,
            block_max_months=24,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.4),
                    TickerWeight("GLD", 0.3),
                    TickerWeight("EFA", 0.3),
                ],
                glide_years=5,
            ),
            savings=GoalSavings(monthly_contribution=1500, start_year=0),
            retirement=GoalRetirement(
                withdrawal_method="fixed_real",
                monthly_withdrawal=3000,
                withdrawal_rate=0.04,
                start_year=5,
            ),
            tax=TaxConfig(),
        )

        engine = MonteCarloEngine.__new__(MonteCarloEngine)
        engine.nominal_returns = nominal_returns
        engine.cpi_monthly = cpi
        engine.tickers = list(nominal_returns.columns)

        result = engine.run(config, seed=42)

        display_months = 10 * 12
        display_points = display_months + 1
        assert result["schema_version"] == 5
        assert len(result["months"]) == display_points
        assert result["months"][-1] == display_months
        assert result["n_simulations"] == 50
        assert len(result["sample_paths"]) == 32
        assert set(result["extreme_paths"]) == {"best", "worst"}
        assert len(result["extreme_paths"]["best"]) == display_points
        assert len(result["extreme_paths"]["worst"]) == display_points
        assert len(result["vulnerability_progression"]) == 61
        assert result["vulnerability_progression"][0] == 0.0
        assert result["vulnerability_progression"][-1] == result["vulnerability_score"]
        assert 0.0 <= result["cumulative_survival_retire_plus_30"] <= 1.0

        for pkey in ["p5", "p10", "p25", "p50", "p75", "p90", "p95"]:
            assert pkey in result["percentiles"]
            assert len(result["percentiles"][pkey]) == display_points
            assert np.isfinite(result["percentiles"][pkey][-1])

        for pkey in result["percentiles"]:
            arr = np.array(result["percentiles"][pkey])
            assert not np.any(np.isnan(arr)), f"NaN found in {pkey}"

        p10 = np.array(result["percentiles"]["p10"])
        p50 = np.array(result["percentiles"]["p50"])
        p90 = np.array(result["percentiles"]["p90"])
        assert np.all(p10 <= p50 + 1e-6)
        assert np.all(p50 <= p90 + 1e-6)

        assert 0.0 <= result["ruin_rate"] <= 1.0

        for pkey in result["percentiles"]:
            assert result["percentiles"][pkey][0] == pytest.approx(600_000)

    def test_engine_load_uses_data_source(self, sharadar_temp_data_dir):
        engine = MonteCarloEngine(sharadar_temp_data_dir, data_source="sharadar")
        engine.load(["SPY", "GLD", "EFA"])

        assert engine.nominal_returns is not None
        assert engine.nominal_returns.shape[0] > 0
        assert engine.nominal_returns.shape[1] == 3
        assert not engine.nominal_returns.isna().any().any()

    def test_engine_load_without_sharadar_fails_on_sharadar_dir(self, sharadar_temp_data_dir):
        engine = MonteCarloEngine(sharadar_temp_data_dir, data_source="yfinance")
        with pytest.raises(FileNotFoundError):
            engine.load(["SPY", "GLD", "EFA"])


class TestBacktestPipeline:
    def test_load_backtest_data_sharadar(self, sharadar_temp_data_dir):
        total_returns, price_returns, cpi = load_backtest_data(
            sharadar_temp_data_dir, ["SPY", "GLD", "EFA"], data_source="sharadar"
        )

        assert isinstance(total_returns, pd.DataFrame)
        assert isinstance(price_returns, pd.DataFrame)
        assert isinstance(cpi, pd.Series)

        assert list(total_returns.columns) == ["SPY", "GLD", "EFA"]
        assert list(price_returns.columns) == ["SPY", "GLD", "EFA"]

        assert total_returns.index.equals(price_returns.index)
        assert total_returns.index.equals(cpi.index)

        assert not total_returns.isna().any().any()
        assert not price_returns.isna().any().any()
        assert not cpi.isna().any()

        assert len(total_returns) > 0

    def test_backtest_data_missing_ticker_raises(self, sharadar_temp_data_dir):
        with pytest.raises(FileNotFoundError):
            load_backtest_data(sharadar_temp_data_dir, ["SPY", "NONEXISTENT"], data_source="sharadar")

    def test_backtest_data_cpi_reasonable(self, sharadar_temp_data_dir):
        _, _, cpi = load_backtest_data(sharadar_temp_data_dir, ["SPY", "GLD", "EFA"], data_source="sharadar")

        assert 0.0 < cpi.mean() < 0.01
        assert cpi.abs().max() < 0.05

    @pytest.mark.parametrize(
        ("case", "close", "closeunadj", "closeadj", "expected_income"),
        [
            ("forward-split", [50.0, 50.0], [100.0, 50.0], [50.0, 50.0], 0.0),
            ("reverse-split", [100.0, 100.0], [50.0, 100.0], [100.0, 100.0], 0.0),
            ("dividend-only", [100.0, 98.0], [100.0, 98.0], [100.0, 100.0], 20.0),
            ("split-and-dividend", [50.0, 49.0], [100.0, 49.0], [50.0, 50.0], 20.0),
        ],
    )
    def test_provider_to_backtest_preserves_corporate_action_wealth_and_income(
        self,
        tmp_path,
        case,
        close,
        closeunadj,
        closeadj,
        expected_income,
    ):
        data_dir = tmp_path / case
        inflation_dir = data_dir / "cache" / "inflation"
        inflation_dir.mkdir(parents=True)
        dates = pd.to_datetime(["2024-01-31", "2024-02-29"])
        pd.DataFrame({"Date": dates, "CPI": [100.0, 100.0]}).to_csv(
            inflation_dir / "inflation.csv",
            index=False,
        )

        market = MarketFixture(
            meta={"TEST": stock_meta("TEST")},
            prices=lambda _ticker, _start: [
                {"date": date.date().isoformat(), "close": raw, "closeadj": adjusted}
                for date, raw, adjusted in zip(dates, close, closeadj)
            ],
        )
        download_ticker("TEST", str(data_dir), data_source="sharadar", provider=market.provider())

        total_returns, price_returns, cpi = load_backtest_data(
            str(data_dir),
            ["TEST"],
            data_source="sharadar",
        )
        wealth, monthly_returns, _drawdown, income, _leverage, _cashflows = _simulate_portfolio(
            total_returns.to_numpy(dtype=float),
            price_returns.to_numpy(dtype=float),
            cpi.to_numpy(dtype=float),
            np.array([1.0]),
            1_000.0,
            "none",
            "none",
            0.0,
            False,
        )

        assert total_returns["TEST"].tolist() == pytest.approx([0.0])
        assert price_returns["TEST"].tolist() == pytest.approx([close[1] / close[0] - 1.0])
        assert wealth.tolist() == pytest.approx([1_000.0])
        assert np.prod(1.0 + monthly_returns) - 1.0 == pytest.approx(0.0)
        assert income.tolist() == pytest.approx([expected_income])
