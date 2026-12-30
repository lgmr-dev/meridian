import io

import numpy as np
import pandas as pd
import pytest

from server.platform.market_data import fx_history
from server.platform.market_data.fx_history import _load_cached, _write_cache, download_fx_history


def _install_valid_upstream(monkeypatch):
    dexuseu = pd.Series(
        [1.05, 1.10, 1.15, 1.20],
        index=pd.to_datetime(["1999-01-04", "1999-01-29", "1999-02-01", "1999-02-26"]),
        name="DEXUSEU",
    )
    exgeus = pd.Series(
        [fx_history.DM_EUR_CONVERSION, fx_history.DM_EUR_CONVERSION],
        index=pd.to_datetime(["1998-11-01", "1998-12-01"]),
        name="EXGEUS",
    )

    monkeypatch.setattr(fx_history, "_fred_daily_series", lambda _url, _column: dexuseu.copy())
    monkeypatch.setattr(fx_history, "_fred_monthly_series", lambda _url, _column: exgeus.copy())


def test_fred_fx_download_uses_daily_series_and_bounded_timeout(monkeypatch):
    captured = {}

    def open_url(url, *, timeout):
        captured.update(url=url, timeout=timeout)
        return io.BytesIO(b"DATE,DEXUSEU\n2024-01-30,1.10\n2024-01-31,1.20\n")

    monkeypatch.setattr(fx_history.urllib.request, "urlopen", open_url)

    series = fx_history._fred_daily_series(fx_history.DEXUSEU_URL, "DEXUSEU")

    assert captured == {"url": fx_history.DEXUSEU_URL, "timeout": 30}
    assert series.tolist() == [1.10, 1.20]


@pytest.mark.parametrize(
    ("payload", "error"),
    [
        (
            b"DATE,DEXUSEU\n2024-02-01,1.20\n2024-01-31,1.10\n",
            "chronological order",
        ),
        (
            b"DATE,DEXUSEU\n2024-01-31,1.10\n2024-01-31,1.50\n2024-02-01,1.20\n",
            "duplicate daily observation at 2024-01-31",
        ),
        (
            b"DATE,DEXUSEU\nnot-a-date,1.10\n2024-02-01,1.20\n",
            "invalid date",
        ),
        (
            b"DATE,DEXUSEU\n2024-01-31,-1.10\n2024-02-01,1.20\n",
            "non-positive level at 2024-01-31",
        ),
        (
            b"DATE,DEXUSEU\n2024-01-31,inf\n2024-02-01,1.20\n",
            "non-finite level at 2024-01-31",
        ),
    ],
    ids=["out-of-order", "duplicate-day", "invalid-date", "non-positive", "non-finite"],
)
def test_fred_fx_parser_rejects_corruption_before_normalization(monkeypatch, payload, error):
    monkeypatch.setattr(fx_history.urllib.request, "urlopen", lambda *_args, **_kwargs: io.BytesIO(payload))

    with pytest.raises(ValueError, match=error):
        fx_history._fred_daily_series(fx_history.DEXUSEU_URL, "DEXUSEU")


def test_fred_daily_fx_parser_drops_documented_missing_observations(monkeypatch):
    payload = b"DATE,DEXUSEU\n2024-01-30,.\n2024-01-31,1.10\n2024-02-01,1.20\n"
    monkeypatch.setattr(fx_history.urllib.request, "urlopen", lambda *_args, **_kwargs: io.BytesIO(payload))

    series = fx_history._fred_daily_series(fx_history.DEXUSEU_URL, "DEXUSEU")

    assert series.index.tolist() == [pd.Timestamp("2024-01-31"), pd.Timestamp("2024-02-01")]
    assert series.tolist() == [1.10, 1.20]


def test_download_uses_last_daily_fx_observation_in_each_post_1999_month(tmp_path, monkeypatch):
    _install_valid_upstream(monkeypatch)

    levels = download_fx_history(tmp_path)

    assert levels.loc[pd.Period("1999-01", freq="M")] == pytest.approx(1.10)
    assert levels.loc[pd.Period("1999-02", freq="M")] == pytest.approx(1.20)


def test_daily_fx_month_end_levels_exclude_the_in_progress_month():
    daily = pd.Series(
        [1.10, 1.20, 1.30],
        index=pd.to_datetime(["2026-07-31", "2026-08-07", "2026-08-08"]),
    )

    levels = fx_history._daily_month_end_levels(daily, as_of=pd.Timestamp("2026-08-09"))

    assert levels.index.tolist() == [pd.Period("2026-07", freq="M")]
    assert levels.tolist() == [1.10]


@pytest.mark.parametrize(
    "invalid_cache",
    [
        "Date,USD_PER_EUR\n2024-01-31,1.10\n2024-03-31,1.20\n",
        "Date,USD_PER_EUR\n2024-02-29,1.20\n2024-01-31,1.10\n",
        "Date,USD_PER_EUR\n2024-01-31,1.10\n2024-02-29,inf\n",
        "Date,USD_PER_EUR\n2024-01-31,1.10\nnot-a-date,1.20\n",
    ],
    ids=["gap", "out-of-order", "non-finite", "invalid-date"],
)
def test_invalid_fresh_fx_cache_refreshes_from_valid_upstream(tmp_path, monkeypatch, invalid_cache):
    cache_path = tmp_path / "cache" / "inflation" / "eurusd_month_end_history.csv"
    cache_path.parent.mkdir(parents=True)
    cache_path.write_text(invalid_cache, encoding="utf-8")
    _install_valid_upstream(monkeypatch)

    levels = download_fx_history(tmp_path)

    assert levels.index.tolist() == list(pd.period_range("1998-11", "1999-02", freq="M"))
    pd.testing.assert_series_equal(_load_cached(cache_path), levels)


def test_invalid_upstream_fx_reuses_validated_stale_cache(tmp_path, monkeypatch):
    cache_path = tmp_path / "cache" / "inflation" / "eurusd_month_end_history.csv"
    cache_path.parent.mkdir(parents=True)
    previous = "Date,USD_PER_EUR\n2024-01-31,1.10\n2024-02-29,1.20\n"
    cache_path.write_text(previous, encoding="utf-8")
    invalid = {
        "DEXUSEU": pd.Series([1.10], index=pd.to_datetime(["1999-01-29"])),
        "EXGEUS": pd.Series([fx_history.DM_EUR_CONVERSION], index=pd.to_datetime(["1998-11-01"])),
    }
    monkeypatch.setattr(fx_history, "_fred_daily_series", lambda _url, column: invalid[column].copy())
    monkeypatch.setattr(fx_history, "_fred_monthly_series", lambda _url, column: invalid[column].copy())

    levels = download_fx_history(tmp_path, max_age_hours=0)

    pd.testing.assert_series_equal(levels, _load_cached(cache_path))
    assert cache_path.read_text(encoding="utf-8") == previous
    assert not list(cache_path.parent.glob("*.tmp"))


def test_invalid_upstream_fx_without_valid_cache_fails_closed(tmp_path, monkeypatch):
    invalid = {
        "DEXUSEU": pd.Series([1.10], index=pd.to_datetime(["1999-01-29"])),
        "EXGEUS": pd.Series([fx_history.DM_EUR_CONVERSION], index=pd.to_datetime(["1998-11-01"])),
    }
    monkeypatch.setattr(fx_history, "_fred_daily_series", lambda _url, column: invalid[column].copy())
    monkeypatch.setattr(fx_history, "_fred_monthly_series", lambda _url, column: invalid[column].copy())

    with pytest.raises(ValueError, match="Missing EUR/USD level at 1998-12"):
        download_fx_history(tmp_path, max_age_hours=0)


def test_fx_cache_writer_validates_before_publication(tmp_path):
    cache_path = tmp_path / "cache" / "inflation" / "eurusd_month_end_history.csv"
    cache_path.parent.mkdir(parents=True)
    previous = "Date,USD_PER_EUR\n2024-01-31,1.10\n2024-02-29,1.20\n"
    cache_path.write_text(previous, encoding="utf-8")
    invalid = pd.Series(
        [1.10, np.inf],
        index=pd.period_range("2024-01", periods=2, freq="M"),
        name="USD_PER_EUR",
    )

    with pytest.raises(ValueError, match="Non-finite EUR/USD level at 2024-02"):
        _write_cache(cache_path, invalid)

    assert cache_path.read_text(encoding="utf-8") == previous
    assert not list(cache_path.parent.glob("*.tmp"))
