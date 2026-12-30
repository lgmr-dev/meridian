import io
import logging
import os
import tempfile
import time
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd

DEXUSEU_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DEXUSEU"
EXGEUS_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=EXGEUS"
DM_EUR_CONVERSION = 1.95583
NETWORK_TIMEOUT_SECONDS = 30
logger = logging.getLogger(__name__)


def _cache_path(data_dir: Path) -> Path:
    return Path(data_dir) / "cache" / "inflation" / "eurusd_month_end_history.csv"


def _is_stale(path: Path, max_age_hours: float = 24.0) -> bool:
    if not path.exists():
        return True
    age = time.time() - path.stat().st_mtime
    return age > max_age_hours * 3600


def _fred_monthly_series(url: str, value_column: str) -> pd.Series:
    with urllib.request.urlopen(url, timeout=NETWORK_TIMEOUT_SECONDS) as response:
        raw = pd.read_csv(io.BytesIO(response.read()))
    date_col = next((c for c in raw.columns if c.lower() in {"date", "observation_date"}), raw.columns[0])
    val_col = value_column if value_column in raw.columns else raw.columns[-1]
    clean = raw[[date_col, val_col]].rename(columns={date_col: "Date", val_col: "value"})
    clean["Date"] = pd.to_datetime(clean["Date"], format="%Y-%m-%d", errors="coerce")
    if clean["Date"].isna().any():
        row = int(np.flatnonzero(clean["Date"].isna().to_numpy())[0])
        raise ValueError(f"{value_column} contains an invalid date at row {row + 2}")
    periods = pd.DatetimeIndex(clean["Date"]).to_period("M")
    if periods.has_duplicates:
        duplicate = periods[periods.duplicated()][0]
        raise ValueError(f"{value_column} contains duplicate monthly observation at {duplicate}")
    if not periods.is_monotonic_increasing:
        raise ValueError(f"{value_column} monthly observations must be in chronological order")
    clean["value"] = pd.to_numeric(clean["value"], errors="coerce")
    values = clean["value"].to_numpy(dtype=float)
    if not np.isfinite(values).all():
        bad = int(np.flatnonzero(~np.isfinite(values))[0])
        raise ValueError(f"{value_column} contains a non-finite level at {periods[bad]}")
    if not (values > 0).all():
        bad = int(np.flatnonzero(values <= 0)[0])
        raise ValueError(f"{value_column} contains a non-positive level at {periods[bad]}")
    return clean.set_index("Date")["value"]


def _fred_daily_series(url: str, value_column: str) -> pd.Series:
    with urllib.request.urlopen(url, timeout=NETWORK_TIMEOUT_SECONDS) as response:
        raw = pd.read_csv(io.BytesIO(response.read()), dtype=str)
    date_col = next((c for c in raw.columns if c.lower() in {"date", "observation_date"}), raw.columns[0])
    val_col = value_column if value_column in raw.columns else raw.columns[-1]
    clean = raw[[date_col, val_col]].rename(columns={date_col: "Date", val_col: "value"})
    clean["Date"] = pd.to_datetime(clean["Date"], format="%Y-%m-%d", errors="coerce")
    if clean["Date"].isna().any():
        row = int(np.flatnonzero(clean["Date"].isna().to_numpy())[0])
        raise ValueError(f"{value_column} contains an invalid date at row {row + 2}")
    dates = pd.DatetimeIndex(clean["Date"])
    if dates.has_duplicates:
        duplicate = dates[dates.duplicated()][0]
        raise ValueError(f"{value_column} contains duplicate daily observation at {duplicate.date()}")
    if not dates.is_monotonic_increasing:
        raise ValueError(f"{value_column} daily observations must be in chronological order")

    missing = clean["value"].isna() | clean["value"].astype(str).str.strip().eq(".")
    clean = clean.loc[~missing].copy()
    if clean.empty:
        raise ValueError(f"{value_column} contains no published daily levels")
    clean["value"] = pd.to_numeric(clean["value"], errors="coerce")
    values = clean["value"].to_numpy(dtype=float)
    observed_dates = pd.DatetimeIndex(clean["Date"])
    if not np.isfinite(values).all():
        bad = int(np.flatnonzero(~np.isfinite(values))[0])
        raise ValueError(f"{value_column} contains a non-finite level at {observed_dates[bad].date()}")
    if not (values > 0).all():
        bad = int(np.flatnonzero(values <= 0)[0])
        raise ValueError(f"{value_column} contains a non-positive level at {observed_dates[bad].date()}")
    return clean.set_index("Date")["value"]


def _monthly_period_levels(series: pd.Series) -> pd.Series:
    monthly = series.copy()
    monthly.index = pd.DatetimeIndex(monthly.index).to_period("M")
    return monthly


def _daily_month_end_levels(series: pd.Series, *, as_of: pd.Timestamp | None = None) -> pd.Series:
    monthly = series.resample("ME").last().dropna()
    monthly.index = pd.DatetimeIndex(monthly.index).to_period("M")
    as_of_timestamp = pd.Timestamp.now(tz="UTC").tz_localize(None) if as_of is None else pd.Timestamp(as_of)
    if as_of_timestamp.tzinfo is not None:
        as_of_timestamp = as_of_timestamp.tz_convert("UTC").tz_localize(None)
    return monthly.loc[monthly.index < as_of_timestamp.to_period("M")]


def _validate_monthly_fx_levels(levels: pd.Series) -> pd.Series:
    numeric = pd.to_numeric(levels, errors="coerce").astype(float)
    if isinstance(numeric.index, pd.PeriodIndex):
        periods = numeric.index.asfreq("M")
    else:
        dates = pd.to_datetime(numeric.index, errors="coerce")
        if dates.isna().any():
            raise ValueError("EUR/USD history contains an invalid date")
        periods = pd.DatetimeIndex(dates).to_period("M")
    if len(periods) < 2:
        raise ValueError("EUR/USD history requires at least two monthly levels")
    if periods.has_duplicates:
        duplicate = periods[periods.duplicated()][0]
        raise ValueError(f"EUR/USD history contains duplicate monthly level at {duplicate}")
    if not periods.is_monotonic_increasing:
        raise ValueError("EUR/USD monthly levels must be in chronological order")
    expected = pd.period_range(periods.min(), periods.max(), freq="M")
    missing = expected.difference(periods)
    if len(missing):
        raise ValueError(f"Missing EUR/USD level at {missing[0]}")
    finite = np.isfinite(numeric.to_numpy(dtype=float))
    if not finite.all():
        bad = int(np.flatnonzero(~finite)[0])
        raise ValueError(f"Non-finite EUR/USD level at {periods[bad]}")
    positive = numeric.to_numpy(dtype=float) > 0
    if not positive.all():
        bad = int(np.flatnonzero(~positive)[0])
        raise ValueError(f"Non-positive EUR/USD level at {periods[bad]}")
    out = numeric.copy()
    out.index = periods
    out.index.name = "Date"
    out.name = "USD_PER_EUR"
    return out


def _load_cached(path: Path) -> pd.Series:
    cached = pd.read_csv(path)
    if "Date" not in cached.columns:
        raise ValueError(f"{path} must contain Date")
    if "USD_PER_EUR" not in cached.columns:
        raise ValueError(f"{path} must contain USD_PER_EUR")
    return _validate_monthly_fx_levels(cached.set_index("Date")["USD_PER_EUR"])


def _write_cache(path: Path, series: pd.Series) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    out = _validate_monthly_fx_levels(series)
    if isinstance(out.index, pd.PeriodIndex):
        out.index = out.index.to_timestamp("M")
    out = out.rename("USD_PER_EUR").reset_index()
    out = out.rename(columns={out.columns[0]: "Date"})
    fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    os.close(fd)
    try:
        out.to_csv(temp_name, index=False)
        os.replace(temp_name, path)
    finally:
        Path(temp_name).unlink(missing_ok=True)


def download_fx_history(data_dir: Path, max_age_hours: float = 24.0) -> pd.Series:
    path = _cache_path(Path(data_dir))
    reusable_stale_cache: pd.Series | None = None
    if path.exists():
        try:
            cached = _load_cached(path)
        except (OSError, ValueError) as exc:
            logger.warning("Rejected invalid EUR/USD cache; refreshing: %s", type(exc).__name__)
        else:
            reusable_stale_cache = cached
            if not _is_stale(path, max_age_hours):
                return cached

    try:
        dexuseu = _daily_month_end_levels(_fred_daily_series(DEXUSEU_URL, "DEXUSEU"))
        exgeus_dm_per_usd = _monthly_period_levels(_fred_monthly_series(EXGEUS_URL, "EXGEUS"))

        pre_1999_eur_per_usd = exgeus_dm_per_usd / DM_EUR_CONVERSION
        pre_1999_usd_per_eur = 1.0 / pre_1999_eur_per_usd
        pre_1999_usd_per_eur = pre_1999_usd_per_eur[pre_1999_usd_per_eur.index < pd.Period("1999-01", freq="M")]
        if pre_1999_usd_per_eur.empty:
            raise ValueError("EXGEUS contains no usable pre-1999 monthly levels")

        post_1999_usd_per_eur = dexuseu[dexuseu.index >= pd.Period("1999-01", freq="M")]
        if post_1999_usd_per_eur.empty:
            raise ValueError("DEXUSEU contains no completed monthly levels from 1999 onward")
        combined = _validate_monthly_fx_levels(pd.concat([pre_1999_usd_per_eur, post_1999_usd_per_eur]).sort_index())

        _write_cache(path, combined)
        return combined
    except Exception as exc:
        if reusable_stale_cache is not None:
            logger.warning(
                "EUR/USD refresh failed; retaining the last validated cache generation: %s",
                type(exc).__name__,
            )
            return reusable_stale_cache
        raise


def fx_monthly_returns(data_dir: Path) -> pd.Series:
    usd_per_eur = _validate_monthly_fx_levels(download_fx_history(Path(data_dir)))
    eur_per_usd = 1.0 / usd_per_eur
    ret = eur_per_usd.pct_change(fill_method=None).iloc[1:]
    finite = np.isfinite(ret.to_numpy(dtype=float))
    if not finite.all():
        bad = int(np.flatnonzero(~finite)[0])
        raise ValueError(f"Non-finite EUR/USD return at {ret.index[bad]}")
    ret.name = "EUR_PER_USD_RETURN"
    return ret
