import io

import numpy as np
import pandas as pd
import pytest

from server.platform.market_data import hicp_history
from server.platform.market_data.hicp_history import (
    _load_cached,
    _validate_monthly_hicp_levels,
    _write_cache,
    download_hicp,
)


def test_fred_hicp_download_uses_a_bounded_timeout(monkeypatch):
    captured = {}

    def open_url(url, *, timeout):
        captured.update(url=url, timeout=timeout)
        return io.BytesIO(f"DATE,{hicp_history.HICP_COLUMN}\n2024-01-01,100.0\n2024-02-01,101.0\n".encode())

    monkeypatch.setattr(hicp_history.urllib.request, "urlopen", open_url)

    frame = hicp_history._fred_hicp_frame()

    assert captured == {"url": hicp_history.HICP_URL, "timeout": 30}
    assert frame[hicp_history.HICP_COLUMN].tolist() == [100.0, 101.0]


def test_failed_hicp_cache_publication_preserves_previous_artifact(tmp_path, monkeypatch):
    cache_path = tmp_path / "cache" / "inflation" / "hicp_history.csv"
    cache_path.parent.mkdir(parents=True)
    cache_path.write_text("Date,HICP\n2024-01-31,100.0\n", encoding="utf-8")

    def fail_write(*_args, **_kwargs):
        raise OSError("simulated interrupted HICP write")

    monkeypatch.setattr(pd.DataFrame, "to_csv", fail_write)
    replacement = pd.Series(
        [101.0, 102.0],
        index=pd.period_range("2024-02", periods=2, freq="M"),
        name="HICP",
    )

    with pytest.raises(OSError, match="simulated interrupted HICP write"):
        _write_cache(cache_path, replacement)

    assert cache_path.read_text(encoding="utf-8") == "Date,HICP\n2024-01-31,100.0\n"
    assert not list(cache_path.parent.glob("*.tmp"))


@pytest.mark.parametrize(
    ("series", "message"),
    [
        (
            pd.Series([100.0, 102.0], index=pd.to_datetime(["2024-01-31", "2024-03-31"])),
            "Missing HICP level at 2024-02",
        ),
        (
            pd.Series([100.0, 101.0], index=pd.to_datetime(["2024-01-01", "2024-01-31"])),
            "duplicate monthly level at 2024-01",
        ),
        (
            pd.Series([101.0, 100.0], index=pd.to_datetime(["2024-02-29", "2024-01-31"])),
            "chronological order",
        ),
        (
            pd.Series([100.0, np.inf], index=pd.to_datetime(["2024-01-31", "2024-02-29"])),
            "Non-finite HICP level at 2024-02",
        ),
        (
            pd.Series([100.0, 0.0], index=pd.to_datetime(["2024-01-31", "2024-02-29"])),
            "Non-positive HICP level at 2024-02",
        ),
        (
            pd.Series([100.0, 101.0], index=["2024-01-31", "not-a-date"]),
            "invalid date",
        ),
    ],
)
def test_hicp_monthly_levels_fail_closed(series, message):
    with pytest.raises(ValueError, match=message):
        _validate_monthly_hicp_levels(series)


def test_invalid_fresh_hicp_cache_refreshes_from_valid_upstream(tmp_path, monkeypatch):
    cache_path = tmp_path / "cache" / "inflation" / "hicp_history.csv"
    cache_path.parent.mkdir(parents=True)
    cache_path.write_text("Date,HICP\n2024-01-31,100.0\n2024-03-31,102.0\n", encoding="utf-8")
    upstream = pd.DataFrame(
        {
            "DATE": ["2024-01-01", "2024-02-01", "2024-03-01"],
            hicp_history.HICP_COLUMN: [100.0, 101.0, 102.0],
        }
    )
    monkeypatch.setattr(hicp_history, "_fred_hicp_frame", lambda: upstream.copy())

    levels = download_hicp(tmp_path)

    assert levels.index.tolist() == list(pd.period_range("2024-01", "2024-03", freq="M"))
    assert _load_cached(cache_path).equals(levels)


def test_invalid_upstream_hicp_reuses_validated_stale_cache(tmp_path, monkeypatch):
    cache_path = tmp_path / "cache" / "inflation" / "hicp_history.csv"
    cache_path.parent.mkdir(parents=True)
    previous = "Date,HICP\n2024-01-31,100.0\n2024-02-29,101.0\n"
    cache_path.write_text(previous, encoding="utf-8")
    invalid_upstream = pd.DataFrame(
        {
            "DATE": ["2024-01-01", "2024-03-01"],
            hicp_history.HICP_COLUMN: [100.0, 102.0],
        }
    )
    monkeypatch.setattr(hicp_history, "_fred_hicp_frame", lambda: invalid_upstream.copy())

    levels = download_hicp(tmp_path, max_age_hours=0)

    assert levels.equals(_load_cached(cache_path))
    assert cache_path.read_text(encoding="utf-8") == previous
    assert not list(cache_path.parent.glob("*.tmp"))


def test_invalid_upstream_hicp_without_valid_cache_fails_closed(tmp_path, monkeypatch):
    invalid_upstream = pd.DataFrame(
        {
            "DATE": ["2024-01-01", "2024-03-01"],
            hicp_history.HICP_COLUMN: [100.0, 102.0],
        }
    )
    monkeypatch.setattr(hicp_history, "_fred_hicp_frame", lambda: invalid_upstream.copy())

    with pytest.raises(ValueError, match="Missing HICP level at 2024-02"):
        download_hicp(tmp_path, max_age_hours=0)
