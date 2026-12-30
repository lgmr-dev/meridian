import io
import logging
import os
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd

HICP_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=CP0000EZ19M086NEST"
HICP_COLUMN = "CP0000EZ19M086NEST"
logger = logging.getLogger(__name__)
NETWORK_TIMEOUT_SECONDS = 30


def _cache_path(data_dir: Path) -> Path:
    return Path(data_dir) / "cache" / "inflation" / "hicp_history.csv"


def _is_stale(path: Path, max_age_hours: float = 24.0) -> bool:
    if not path.exists():
        return True
    age = time.time() - path.stat().st_mtime
    return age > max_age_hours * 3600


def _validate_monthly_hicp_levels(levels: pd.Series) -> pd.Series:
    numeric = pd.to_numeric(levels, errors="coerce").astype(float)
    if isinstance(numeric.index, pd.PeriodIndex):
        periods = numeric.index.asfreq("M")
    else:
        dates = pd.to_datetime(numeric.index, errors="coerce")
        if dates.isna().any():
            raise ValueError("HICP history contains an invalid date")
        periods = pd.DatetimeIndex(dates).to_period("M")
    if len(periods) < 2:
        raise ValueError("HICP history requires at least two monthly levels")
    if periods.has_duplicates:
        duplicate = periods[periods.duplicated()][0]
        raise ValueError(f"HICP history contains duplicate monthly level at {duplicate}")
    if not periods.is_monotonic_increasing:
        raise ValueError("HICP monthly levels must be in chronological order")
    expected = pd.period_range(periods.min(), periods.max(), freq="M")
    missing = expected.difference(periods)
    if len(missing):
        raise ValueError(f"Missing HICP level at {missing[0]}")
    finite = np.isfinite(numeric.to_numpy(dtype=float))
    if not finite.all():
        bad = int(np.flatnonzero(~finite)[0])
        raise ValueError(f"Non-finite HICP level at {periods[bad]}")
    positive = numeric.to_numpy(dtype=float) > 0
    if not positive.all():
        bad = int(np.flatnonzero(~positive)[0])
        raise ValueError(f"Non-positive HICP level at {periods[bad]}")
    out = numeric.copy()
    out.index = periods
    out.name = "HICP"
    return out


def _load_cached(path: Path) -> pd.Series:
    cached = pd.read_csv(path)
    if "Date" not in cached.columns:
        raise ValueError(f"{path} must contain Date")
    if "HICP" not in cached.columns:
        raise ValueError(f"{path} must contain HICP")
    return _validate_monthly_hicp_levels(cached.set_index("Date")["HICP"])


def _write_cache(path: Path, series: pd.Series) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    out = _validate_monthly_hicp_levels(series)
    if isinstance(out.index, pd.PeriodIndex):
        out.index = out.index.to_timestamp("M")
    out = out.rename("HICP").reset_index()
    out = out.rename(columns={out.columns[0]: "Date"})
    fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    os.close(fd)
    try:
        out.to_csv(temp_name, index=False)
        os.replace(temp_name, path)
    finally:
        Path(temp_name).unlink(missing_ok=True)


def _fred_hicp_frame() -> pd.DataFrame:
    with urllib.request.urlopen(HICP_URL, timeout=NETWORK_TIMEOUT_SECONDS) as response:
        return pd.read_csv(io.BytesIO(response.read()))


def download_hicp(data_dir: Path, max_age_hours: float = 24.0) -> pd.Series:
    path = _cache_path(Path(data_dir))
    reusable_stale_cache: pd.Series | None = None
    if path.exists():
        try:
            cached = _load_cached(path)
        except (OSError, ValueError) as exc:
            logger.warning("Rejected invalid HICP cache; refreshing: %s", type(exc).__name__)
        else:
            reusable_stale_cache = cached
            if not _is_stale(path, max_age_hours):
                return cached

    try:
        raw = _fred_hicp_frame()
        date_col = next((c for c in raw.columns if c.lower() in {"date", "observation_date"}), raw.columns[0])
        val_col = HICP_COLUMN if HICP_COLUMN in raw.columns else raw.columns[-1]
        clean = raw[[date_col, val_col]].rename(columns={date_col: "Date", val_col: "HICP"})
        series = _validate_monthly_hicp_levels(clean.set_index("Date")["HICP"])

        _write_cache(path, series)
        return series
    except Exception as exc:
        if reusable_stale_cache is not None:
            logger.warning(
                "HICP refresh failed; retaining the last validated cache generation: %s",
                type(exc).__name__,
            )
            return reusable_stale_cache
        raise
