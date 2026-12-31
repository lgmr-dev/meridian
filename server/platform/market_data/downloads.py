import hashlib
import io
import json
import logging
import math
import os
import re
import shutil
import tempfile
import threading
import time
import urllib.request
from collections import OrderedDict
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from pathlib import Path

import numpy as np
import pandas as pd

from server.platform.market_data.provider import BUILT_IN_PROVIDER, MarketDataProvider

logger = logging.getLogger(__name__)


STRATEGY_HISTORY_START = "1990-01-01"

_NETWORK_TIMEOUT_SECONDS = 30

_CPI_MONTH_WITHOUT_SURVEY = pd.Period("2025-10", freq="M")

_CACHE_TICKER_RE = re.compile(r"^[A-Z0-9.\-^]+$")

_PRICE_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")

_MAX_CACHE_TICKER_LENGTH = 20

_CACHE_PROVIDER_DIRS = {"yfinance": "yahoo", "sharadar": "sharadar"}

_TICKER_CACHE_MANIFEST_VERSION = 2

_PRICE_MONTH_SETTLE = pd.Timedelta(hours=6)

_MONTHLY_LEVELS_MEMO_SIZE = 512

_MONTHLY_LEVELS_MEMO: OrderedDict[tuple[str, str, bool, bool, str], pd.DataFrame] = OrderedDict()

_MONTHLY_LEVELS_MEMO_LOCK = threading.Lock()


def _is_brazilian_fii_ticker(ticker: str) -> bool:
    return re.match(r"^[A-Z]{4}11[BF]?\.SA$", ticker.upper().strip()) is not None


def _effective_ticker_data_source(ticker: str, requested_source: str) -> str:
    if requested_source not in _CACHE_PROVIDER_DIRS:
        raise ValueError(f"data_source must be one of {sorted(_CACHE_PROVIDER_DIRS)}")
    return "yfinance" if _is_brazilian_fii_ticker(ticker) else requested_source


def _monthly_inflation_rates(levels: pd.Series, label: str) -> pd.Series:
    numeric = pd.to_numeric(levels, errors="coerce").astype(float)
    if len(numeric) < 2:
        return numeric.iloc[0:0]

    periods = (
        numeric.index if isinstance(numeric.index, pd.PeriodIndex) else pd.DatetimeIndex(numeric.index).to_period("M")
    )
    if periods.has_duplicates:
        raise ValueError(f"{label} contains duplicate monthly observations")
    if not periods.is_monotonic_increasing:
        raise ValueError(f"{label} monthly observations must be in chronological order")
    expected_periods = pd.period_range(periods.min(), periods.max(), freq="M")
    missing_periods = expected_periods.difference(periods)
    if len(missing_periods):
        raise ValueError(f"Missing or non-finite {label} level at {missing_periods[0]}; cannot infer monthly inflation")

    finite = np.isfinite(numeric.to_numpy(dtype=float))
    if not finite.all():
        bad_idx = int(np.flatnonzero(~finite)[0])
        bad_date = numeric.index[bad_idx]
        raise ValueError(f"Missing or non-finite {label} level at {bad_date}; cannot infer monthly inflation")
    if (numeric <= 0).any():
        bad_date = numeric.index[int(np.flatnonzero((numeric <= 0).to_numpy())[0])]
        raise ValueError(f"Non-positive {label} level at {bad_date}; cannot compute monthly inflation")

    rates = numeric.pct_change(fill_method=None).iloc[1:]
    rate_finite = np.isfinite(rates.to_numpy(dtype=float))
    if not rate_finite.all():
        bad_idx = int(np.flatnonzero(~rate_finite)[0])
        bad_date = rates.index[bad_idx]
        raise ValueError(f"Non-finite {label} inflation rate at {bad_date}")
    return rates


def _validate_raw_monthly_inflation_levels(levels: pd.Series, label: str) -> pd.Series:
    numeric = pd.to_numeric(levels, errors="coerce").astype(float)
    dates = pd.to_datetime(numeric.index, errors="coerce")
    invalid_dates = dates.isna()
    if invalid_dates.any():
        row = int(np.flatnonzero(invalid_dates)[0])
        raise ValueError(f"{label} contains an invalid date at row {row + 2}")
    date_index = pd.DatetimeIndex(dates)
    if len(date_index) == 0:
        raise ValueError(f"{label} contains no monthly observations")
    if date_index.has_duplicates:
        duplicate = date_index[date_index.duplicated()][0]
        raise ValueError(f"{label} contains duplicate date {duplicate.date()}")
    if not date_index.is_monotonic_increasing:
        raise ValueError(f"{label} monthly observations must be in chronological order")

    periods = date_index.to_period("M")
    if periods.has_duplicates:
        duplicate = periods[periods.duplicated()][0]
        raise ValueError(f"{label} contains duplicate monthly observation at {duplicate}")
    expected_periods = pd.period_range(periods.min(), periods.max(), freq="M")
    missing_periods = expected_periods.difference(periods)
    if len(missing_periods):
        missing_date = missing_periods[0].to_timestamp("M")
        raise ValueError(f"Missing or non-finite {label} level at {missing_date}; cannot infer monthly inflation")

    finite = np.isfinite(numeric.to_numpy(dtype=float))
    if not finite.all():
        bad = int(np.flatnonzero(~finite)[0])
        bad_date = periods[bad].to_timestamp("M")
        raise ValueError(f"Missing or non-finite {label} level at {bad_date}; cannot infer monthly inflation")
    positive = numeric.to_numpy(dtype=float) > 0
    if not positive.all():
        bad = int(np.flatnonzero(~positive)[0])
        bad_date = periods[bad].to_timestamp("M")
        raise ValueError(f"Non-positive {label} level at {bad_date}; cannot compute monthly inflation")

    validated = numeric.copy()
    validated.index = date_index
    validated.name = label
    return validated


def _validate_reusable_cpi_levels(levels: pd.Series) -> pd.Series:
    validated = _validate_raw_monthly_inflation_levels(levels, "CPI")
    if len(validated) < 2:
        raise ValueError("CPI history requires at least two complete monthly levels")
    _monthly_inflation_rates(validated.resample("ME").last(), "CPI")
    return validated


def _estimate_cpi_month_without_survey(cpi: pd.DataFrame) -> pd.DataFrame:
    """Fill October 2025 as BLS does: https://www.bls.gov/cpi/factsheets/approximating-missing-data.htm"""
    levels = pd.to_numeric(cpi["CPI"], errors="coerce")
    periods = pd.to_datetime(cpi["Date"], errors="coerce").dt.to_period("M")
    neighbours = levels[periods.isin([_CPI_MONTH_WITHOUT_SURVEY - 1, _CPI_MONTH_WITHOUT_SURVEY + 1])]
    if len(neighbours) != 2 or not (np.isfinite(neighbours) & (neighbours > 0)).all():
        return cpi.assign(Estimated=False)
    estimated = (periods == _CPI_MONTH_WITHOUT_SURVEY) & cpi["CPI"].isna()
    return cpi.assign(CPI=cpi["CPI"].mask(estimated, math.sqrt(neighbours.prod())), Estimated=estimated)


def estimated_cpi_months(data_dir: str, first: pd.Timestamp, last: pd.Timestamp) -> list[str]:
    cpi = pd.read_csv(_inflation_csv_path(data_dir))
    if "Estimated" not in cpi:
        return []
    months = pd.to_datetime(cpi.loc[cpi["Estimated"].eq(True), "Date"]).dt.to_period("M")
    return [str(month) for month in months if month + 1 >= first.to_period("M") and month <= last.to_period("M")]


def _complete_cpi_prefix(levels: pd.Series) -> pd.Series:
    numeric = pd.to_numeric(levels, errors="coerce").astype(float)
    dates = pd.to_datetime(numeric.index, errors="coerce")
    if dates.isna().any():
        row = int(np.flatnonzero(dates.isna())[0])
        raise ValueError(f"CPI contains an invalid date at row {row + 2}")
    periods = pd.DatetimeIndex(dates).to_period("M")
    if periods.has_duplicates:
        duplicate = periods[periods.duplicated()][0]
        raise ValueError(f"CPI contains duplicate monthly observation at {duplicate}")
    if not periods.is_monotonic_increasing:
        raise ValueError("CPI monthly observations must be in chronological order")
    if len(periods) == 0:
        raise ValueError("CPI contains no monthly observations")

    expected = pd.period_range(periods.min(), periods.max(), freq="M")
    first_unavailable = len(numeric)
    missing = expected.difference(periods)
    if len(missing):
        first_unavailable = min(first_unavailable, int(missing[0].ordinal - periods[0].ordinal))
    finite = np.isfinite(numeric.to_numpy(dtype=float))
    if not finite.all():
        first_unavailable = min(first_unavailable, int(np.flatnonzero(~finite)[0]))
    if (numeric.iloc[:first_unavailable] <= 0).any():
        bad = int(np.flatnonzero((numeric.iloc[:first_unavailable] <= 0).to_numpy())[0])
        raise ValueError(f"Non-positive CPI level at {periods[bad].to_timestamp('M')}; cannot compute inflation")

    prefix = numeric.iloc[:first_unavailable].copy()
    prefix.index = pd.DatetimeIndex(dates[:first_unavailable])
    prefix.name = "CPI"
    return _validate_reusable_cpi_levels(prefix)


def _download_url_to_file(url: str, destination: str | Path) -> None:
    with urllib.request.urlopen(url, timeout=_NETWORK_TIMEOUT_SECONDS) as response, open(destination, "wb") as out:
        shutil.copyfileobj(response, out)


def _monthly_price_levels(
    frame: pd.DataFrame,
    ticker: str,
    *,
    require_close: bool = False,
    require_dividends: bool = False,
    as_of: pd.Timestamp | None = None,
) -> pd.DataFrame:
    if isinstance(frame.columns, pd.MultiIndex):
        frame = frame.copy()
        frame.columns = [str(column[0]) for column in frame.columns]

    def _unique_column(normalized_name: str, display_name: str) -> str:
        matches = [str(column) for column in frame.columns if str(column).strip().lower() == normalized_name]
        if len(matches) != 1:
            raise ValueError(
                f"{ticker}.csv must contain exactly one official {display_name!r} column; found {matches or 'none'}"
            )
        return matches[0]

    date_col = _unique_column("date", "Date")
    adjusted_col = _unique_column("adj close", "Adj Close")
    close_col = _unique_column("close", "Close") if require_close else None

    dates = pd.to_datetime(frame[date_col], errors="coerce")
    invalid_dates = dates.isna().to_numpy()
    if invalid_dates.any():
        row = int(np.flatnonzero(invalid_dates)[0])
        raise ValueError(f"{ticker}.csv contains an invalid Date at row {row + 2}")
    date_index = pd.DatetimeIndex(dates)
    if date_index.has_duplicates:
        duplicate = date_index[date_index.duplicated()][0]
        raise ValueError(f"{ticker}.csv contains duplicate price date {duplicate.date()}")
    if not date_index.is_monotonic_increasing:
        raise ValueError(f"{ticker}.csv price observations must be in chronological order")
    if len(date_index) == 0:
        raise ValueError(f"{ticker}.csv contains no price observations")

    validated = pd.DataFrame(index=date_index)
    quote_quantum = pd.DataFrame(index=date_index)
    price_columns = [(adjusted_col, "Adj Close", "adjusted price")]
    if close_col is not None:
        price_columns.append((close_col, "Close", "price-only level"))
    for column, output_name, label in price_columns:
        quantums = []
        for raw in frame[column]:
            try:
                parsed = Decimal(str(raw).strip())
                if not parsed.is_finite():
                    quantums.append(np.nan)
                    continue
                exponent = parsed.as_tuple().exponent
                decimal_places = min(max(-int(exponent), 0), 15)
                quantums.append(10.0 ** (-decimal_places))
            except (InvalidOperation, TypeError, ValueError):
                quantums.append(np.nan)
        quote_quantum[output_name] = quantums
        values = pd.to_numeric(frame[column], errors="coerce").to_numpy(dtype=float)
        finite = np.isfinite(values)
        if not finite.all():
            bad = int(np.flatnonzero(~finite)[0])
            raise ValueError(f"Non-finite {label} for {ticker} at {date_index[bad].date()}")
        positive = values > 0
        if not positive.all():
            bad = int(np.flatnonzero(~positive)[0])
            raise ValueError(f"Non-positive {label} for {ticker} at {date_index[bad].date()}")
        validated[output_name] = values

    observed_months = date_index.to_period("M").unique()
    expected_months = pd.period_range(observed_months.min(), observed_months.max(), freq="M")
    missing_months = expected_months.difference(observed_months)
    if len(missing_months):
        raise ValueError(f"Missing {ticker} price observation at {missing_months[0]}")

    monthly = validated.resample("ME").last()
    monthly_quantum = quote_quantum.resample("ME").last()
    if require_dividends:
        action_columns = [_unique_column("dividends", "Dividends")]
        if any(str(column).strip().lower() == "capital gains" for column in frame.columns):
            action_columns.append(_unique_column("capital gains", "Capital Gains"))
        has_distribution = pd.Series(False, index=date_index)
        for column in action_columns:
            amounts = pd.to_numeric(frame[column].astype(str), errors="coerce").to_numpy(dtype=float)
            invalid = ~np.isfinite(amounts) | (amounts < 0)
            if invalid.any():
                bad = int(np.flatnonzero(invalid)[0])
                raise ValueError(f"Invalid {column} for {ticker} at {date_index[bad].date()}")
            has_distribution |= amounts > 0
        monthly["Has Distribution"] = has_distribution.resample("ME").max()
    as_of_timestamp = pd.Timestamp.now(tz="UTC").tz_localize(None) if as_of is None else pd.Timestamp(as_of)
    if as_of_timestamp.tzinfo is not None:
        as_of_timestamp = as_of_timestamp.tz_convert("UTC").tz_localize(None)
    current_month = as_of_timestamp.to_period("M")
    if date_index[-1].to_period("M") == current_month:
        complete_month = monthly.index.to_period("M") < current_month
        monthly = monthly.loc[complete_month]
        monthly_quantum = monthly_quantum.loc[complete_month]
    if monthly.empty:
        raise ValueError(f"{ticker}.csv contains no completed monthly price observations")
    if monthly.isna().any().any():
        row, column = np.argwhere(monthly.isna().to_numpy())[0]
        raise ValueError(
            f"Missing {ticker} {monthly.columns[int(column)]} level at {monthly.index[int(row)].to_period('M')}"
        )
    monthly.attrs["quote_quantum"] = {
        column: tuple(float(value) for value in monthly_quantum[column].to_numpy(dtype=float))
        for column in monthly_quantum.columns
    }
    return monthly


def _load_monthly_price_levels(
    path: str, ticker: str, *, require_close: bool = False, require_dividends: bool = False
) -> pd.DataFrame:
    try:
        content = Path(path).read_bytes()
    except OSError as exc:
        raise ValueError(f"Unable to read {ticker} price cache {path}: {exc}") from exc
    as_of = pd.Timestamp.now(tz="UTC").tz_localize(None)
    key = (hashlib.sha256(content).hexdigest(), ticker, require_close, require_dividends, str(as_of.to_period("M")))
    with _MONTHLY_LEVELS_MEMO_LOCK:
        levels = _MONTHLY_LEVELS_MEMO.get(key)
        if levels is not None:
            _MONTHLY_LEVELS_MEMO.move_to_end(key)
    if levels is None:
        try:
            frame = pd.read_csv(io.BytesIO(content), dtype=str, keep_default_na=False)
        except Exception as exc:
            raise ValueError(f"Unable to read {ticker} price cache {path}: {exc}") from exc
        levels = _monthly_price_levels(
            frame, ticker, require_close=require_close, require_dividends=require_dividends, as_of=as_of
        )
        with _MONTHLY_LEVELS_MEMO_LOCK:
            _MONTHLY_LEVELS_MEMO[key] = levels
            while len(_MONTHLY_LEVELS_MEMO) > _MONTHLY_LEVELS_MEMO_SIZE:
                _MONTHLY_LEVELS_MEMO.popitem(last=False)
    return levels.copy(deep=True)


def _is_stale(path: str, max_age_hours: float = 24.0) -> bool:
    if not os.path.exists(path):
        return True
    age = time.time() - os.path.getmtime(path)
    return age > max_age_hours * 3600


def _fetched_in_current_month(path: str) -> bool:
    month_start = pd.Timestamp(time.time(), unit="s", tz="UTC").normalize().replace(day=1)
    return pd.Timestamp(os.path.getmtime(path), unit="s", tz="UTC") >= month_start


def _holds_completed_months(path: str) -> bool:
    month_start = pd.Timestamp(time.time(), unit="s", tz="UTC").normalize().replace(day=1)
    if pd.Timestamp(os.path.getmtime(path), unit="s", tz="UTC") < month_start + _PRICE_MONTH_SETTLE:
        return False
    try:
        dates = pd.read_csv(path, usecols=lambda column: column.strip().lower() == "date", dtype=str)
        return pd.Timestamp(dates.iloc[-1, 0]) >= month_start.tz_localize(None) - pd.offsets.BDay(1)
    except Exception:
        return False


def _safe_cache_ticker(ticker: str) -> str:
    clean = (ticker or "").strip().upper()
    if len(clean) > _MAX_CACHE_TICKER_LENGTH or not _CACHE_TICKER_RE.fullmatch(clean):
        raise ValueError(
            f"ticker must match {_CACHE_TICKER_RE.pattern} and be at most {_MAX_CACHE_TICKER_LENGTH} characters"
        )
    return clean


def _cache_provider_dir(data_source: str) -> str:
    try:
        return _CACHE_PROVIDER_DIRS[data_source]
    except KeyError as exc:
        raise ValueError(f"data_source must be one of {sorted(_CACHE_PROVIDER_DIRS)}") from exc


def _safe_data_path(data_dir: str, *parts: str) -> Path:
    root = Path(data_dir).expanduser().resolve()
    candidate = root.joinpath(*parts)
    if not candidate.resolve().is_relative_to(root):
        raise ValueError("resolved cache path escapes the configured data directory")
    return candidate


def _ticker_csv_path(data_dir: str, ticker: str, data_source: str = "yfinance") -> str:
    clean = _safe_cache_ticker(ticker)
    subdir = _cache_provider_dir(data_source)
    new_path = _safe_data_path(data_dir, "cache", subdir, f"{clean}.csv")
    if new_path.exists():
        return str(new_path)
    legacy_path = _safe_data_path(data_dir, f"{clean}.csv")
    if legacy_path.exists():
        return str(legacy_path)
    return str(new_path)


def _ticker_csv_write_path(data_dir: str, ticker: str, data_source: str = "yfinance") -> str:
    clean = _safe_cache_ticker(ticker)
    subdir = _cache_provider_dir(data_source)
    directory = _safe_data_path(data_dir, "cache", subdir)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory.chmod(0o700)
    return str(_safe_data_path(data_dir, "cache", subdir, f"{clean}.csv"))


def _inflation_csv_path(data_dir: str) -> str:
    new_path = os.path.join(data_dir, "cache", "inflation", "inflation.csv")
    if os.path.exists(new_path):
        return new_path
    legacy_path = os.path.join(data_dir, "inflation.csv")
    if os.path.exists(legacy_path):
        return legacy_path
    return new_path


def _inflation_csv_write_path(data_dir: str) -> str:
    d = os.path.join(data_dir, "cache", "inflation")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, "inflation.csv")


def _atomic_write_dataframe_csv(frame: pd.DataFrame, path: str | Path, **to_csv_kwargs) -> str:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=target.parent)
    os.close(fd)
    try:
        frame.to_csv(temp_name, **to_csv_kwargs)
        written_sha256 = _sha256_file(temp_name)
        os.replace(temp_name, target)
    finally:
        Path(temp_name).unlink(missing_ok=True)
    return written_sha256


def _atomic_publish_file(source: str | Path, destination: str | Path) -> None:
    source_path = Path(source)
    target = Path(destination)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=target.parent)
    os.close(fd)
    try:
        with source_path.open("rb") as source_handle, Path(temp_name).open("wb") as target_handle:
            shutil.copyfileobj(source_handle, target_handle)
        os.replace(temp_name, target)
    finally:
        Path(temp_name).unlink(missing_ok=True)


def _atomic_write_json(payload: dict, path: str | Path) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, sort_keys=True, separators=(",", ":"))
            handle.write("\n")
        os.replace(temp_name, target)
    finally:
        Path(temp_name).unlink(missing_ok=True)


def _normalized_history_start(start: str) -> str:
    if not isinstance(start, str) or not start.strip():
        raise ValueError(f"Invalid price-history start date: {start!r}")
    try:
        parsed = pd.Timestamp(start)
        if pd.isna(parsed):
            raise ValueError
        return parsed.date().isoformat()
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Invalid price-history start date: {start!r}") from exc


def _normalize_price_currency(value: object, ticker: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"Provider source currency is unavailable for {ticker}")
    currency = value.strip().upper()
    if _PRICE_CURRENCY_RE.fullmatch(currency) is None:
        raise ValueError(f"Provider source currency is invalid for {ticker}: {value!r}")
    return currency


def _ticker_manifest_path(csv_path: str | Path) -> Path:
    return Path(f"{csv_path}.manifest.json")


def _sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _write_ticker_manifest(
    csv_path: str,
    ticker: str,
    data_source: str,
    requested_start: str,
    price_currency: str,
    provider_plugin: dict[str, str] | None = None,
    *,
    csv_sha256: str | None = None,
) -> None:
    if data_source not in _CACHE_PROVIDER_DIRS:
        raise ValueError(f"data_source must be one of {sorted(_CACHE_PROVIDER_DIRS)}")
    payload = {
        "schema_version": _TICKER_CACHE_MANIFEST_VERSION,
        "ticker": _safe_cache_ticker(ticker),
        "data_source": data_source,
        "requested_start": _normalized_history_start(requested_start),
        "price_currency": _normalize_price_currency(price_currency, ticker),
        "csv_sha256": csv_sha256 or _sha256_file(csv_path),
    }
    if provider_plugin is not None:
        payload["provider_plugin"] = dict(provider_plugin)
    _atomic_write_json(payload, _ticker_manifest_path(csv_path))


_PROVIDER_PLUGIN_KEYS = frozenset({"id", "version", "contract_version", "contract_revision"})


def _valid_provider_plugin(value: object) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == _PROVIDER_PLUGIN_KEYS
        and all(isinstance(item, str) and item for item in value.values())
    )


def _read_ticker_manifest(csv_path: str, ticker: str, data_source: str) -> dict:
    manifest_path = _ticker_manifest_path(csv_path)
    if not manifest_path.exists():
        raise ValueError(f"{ticker} price cache has no query manifest")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"{ticker} price-cache manifest is unreadable") from exc
    if not isinstance(manifest, dict):
        raise ValueError(f"{ticker} price-cache manifest must be a JSON object")

    schema_version = manifest.get("schema_version")
    if type(schema_version) is not int or schema_version != _TICKER_CACHE_MANIFEST_VERSION:
        raise ValueError(f"{ticker} price-cache manifest has an unsupported schema version")
    if manifest.get("ticker") != _safe_cache_ticker(ticker):
        raise ValueError(f"{ticker} price-cache manifest identifies a different ticker")
    if manifest.get("data_source") != data_source:
        raise ValueError(f"{ticker} price-cache manifest identifies a different provider")
    manifest["price_currency"] = _normalize_price_currency(manifest.get("price_currency"), ticker)
    if "provider_plugin" in manifest and not _valid_provider_plugin(manifest["provider_plugin"]):
        raise ValueError(f"{ticker} price-cache manifest has an invalid provider_plugin")
    expected_hash = manifest.get("csv_sha256")
    if not isinstance(expected_hash, str) or expected_hash != _sha256_file(csv_path):
        raise ValueError(f"{ticker} price-cache bytes do not match their query manifest")
    return manifest


def _validate_cached_ticker_artifact(
    csv_path: str,
    ticker: str,
    data_source: str,
    requested_start: str,
    expected_provider_plugin: dict[str, str] | None = None,
) -> None:
    requested_start = _normalized_history_start(requested_start)
    manifest = _read_ticker_manifest(csv_path, ticker, data_source)
    if expected_provider_plugin is not None and manifest.get("provider_plugin") != expected_provider_plugin:
        raise ValueError(f"{ticker} price cache comes from another provider plug-in version")
    try:
        cached_start = _normalized_history_start(manifest.get("requested_start"))
    except ValueError as exc:
        raise ValueError(f"{ticker} price-cache manifest has an invalid requested_start") from exc
    if cached_start > requested_start:
        raise ValueError(
            f"{ticker} price cache was requested from {cached_start}, which does not cover requested start "
            f"{requested_start}"
        )
    _load_monthly_price_levels(csv_path, ticker, require_close=True, require_dividends=data_source == "yfinance")


def download_ticker(
    ticker: str,
    data_dir: str,
    start: str = STRATEGY_HISTORY_START,
    max_age_hours: float = 24.0,
    data_source: str = "yfinance",
    provider: MarketDataProvider | None = None,
) -> str:
    requested_start = _normalized_history_start(start)

    effective_source = _effective_ticker_data_source(ticker, data_source)
    if effective_source != BUILT_IN_PROVIDER and (provider is None or provider.provider_id != effective_source):
        raise ValueError(f"The {effective_source} data source requires its configured provider")

    path = _ticker_csv_write_path(data_dir, ticker, effective_source)
    if os.path.exists(path) and (
        (_fetched_in_current_month(path) and not _is_stale(path, max_age_hours)) or _holds_completed_months(path)
    ):
        try:
            _validate_cached_ticker_artifact(
                path,
                ticker,
                effective_source,
                requested_start,
                None if effective_source == BUILT_IN_PROVIDER else provider.provider_plugin,
            )
        except ValueError as exc:
            print(f"[download] {ticker}.csv cache rejected ({exc}); re-downloading...")
        else:
            print(f"[download] {ticker}.csv fresh and validated, skipping")
            return path

    if effective_source != BUILT_IN_PROVIDER:
        prices = provider.prices(ticker, requested_start, force_refresh=True)
        if prices.frame.empty:
            raise ValueError(f"{effective_source} returned no price data for {ticker}")
        price_currency = _normalize_price_currency(prices.price_currency, ticker)
        write_dir = Path(path).parent
        write_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=f".{_safe_cache_ticker(ticker)}.stage.", dir=write_dir) as stage_dir:
            stage_path = Path(stage_dir) / f"{_safe_cache_ticker(ticker)}.csv"
            prices.frame.to_csv(stage_path)
            _load_monthly_price_levels(str(stage_path), ticker, require_close=True)
            staged_sha256 = _sha256_file(stage_path)
            _atomic_publish_file(stage_path, path)
        _write_ticker_manifest(
            path,
            ticker,
            effective_source,
            requested_start,
            price_currency,
            provider.provider_plugin,
            csv_sha256=staged_sha256,
        )
        return path

    try:
        import yfinance as yf
    except ImportError:
        raise ImportError("pip install yfinance")
    print(f"[download] Fetching {ticker}...")
    df = yf.download(ticker, start=requested_start, auto_adjust=False, actions=True, progress=False)
    if df.empty:
        raise ValueError(f"No data returned for ticker '{ticker}' — it may not exist")
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = [col[0] for col in df.columns]
    df.index = df.index.tz_localize(None)
    metadata = yf.Ticker(ticker).get_history_metadata()
    if not isinstance(metadata, Mapping):
        raise ValueError(f"Provider source currency is unavailable for {ticker}")
    price_currency = _normalize_price_currency(metadata.get("currency"), ticker)
    current_month = pd.Timestamp.now(tz="UTC").tz_localize(None).to_period("M")
    chronological = df.index.is_unique and df.index.is_monotonic_increasing
    if chronological and df.index[-1].to_period("M") == current_month and df["Close"].isna().iloc[-1]:
        df = df.iloc[:-1]
    df.index.name = "Date"
    validation_frame = df.reset_index()
    _monthly_price_levels(validation_frame, ticker, require_close=True, require_dividends=True)
    written_sha256 = _atomic_write_dataframe_csv(df, path)
    _write_ticker_manifest(path, ticker, effective_source, requested_start, price_currency, csv_sha256=written_sha256)
    return path


def download_cpi(data_dir: str, start: str = STRATEGY_HISTORY_START, max_age_hours: float = 24.0) -> str:
    path = _inflation_csv_path(data_dir)
    reusable_stale_cache = False
    if os.path.exists(path):
        try:
            cached = pd.read_csv(path)
            if "Date" not in cached.columns:
                raise ValueError("inflation.csv must have a 'Date' column")
            if "CPI" not in cached.columns:
                alternatives = [column for column in cached.columns if "cpi" in column.lower()]
                if not alternatives:
                    raise ValueError("inflation.csv must have a 'CPI' column")
                cached = cached.rename(columns={alternatives[0]: "CPI"})
            _validate_reusable_cpi_levels(cached.set_index("Date")["CPI"])
        except (OSError, ValueError) as exc:
            print(f"[download] inflation.csv cache rejected ({exc}); re-downloading...")
        else:
            reusable_stale_cache = True
            if not _is_stale(path, max_age_hours):
                print(f"[download] inflation.csv fresh and validated (<{max_age_hours}h), skipping")
                return path
    print("[download] Fetching CPI from FRED...")
    write_path = _inflation_csv_write_path(data_dir)

    try:
        url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL&cosd={start}"
        print("[download] Fetching bounded FRED CSV...")
        fd, tmp_path = tempfile.mkstemp(prefix=".inflation.", suffix=".tmp", dir=Path(write_path).parent)
        os.close(fd)
        _download_url_to_file(url, tmp_path)
        cpi = pd.read_csv(tmp_path)
        col_map = {}
        for col in cpi.columns:
            if col.lower() in ("date", "observation_date"):
                col_map[col] = "Date"
            elif col.lower() in ("cpiaucsl", "value", "cpi"):
                col_map[col] = "CPI"
        cpi = cpi.rename(columns=col_map)
        if "Date" not in cpi.columns or "CPI" not in cpi.columns:
            cpi.columns = ["Date", "CPI"] + list(cpi.columns[2:])
        cpi = _estimate_cpi_month_without_survey(cpi[["Date", "CPI"]])
        prefix = _complete_cpi_prefix(pd.Series(cpi["CPI"].to_numpy(), index=cpi["Date"]))
        out = prefix.rename("CPI").reset_index().rename(columns={prefix.index.name or "index": "Date"})
        out["Estimated"] = cpi["Estimated"].iloc[: len(out)].to_numpy()
        _atomic_write_dataframe_csv(out[["Date", "CPI", "Estimated"]], write_path, index=False)
        Path(tmp_path).unlink(missing_ok=True)
        return write_path
    except Exception as e:
        if "tmp_path" in locals():
            Path(tmp_path).unlink(missing_ok=True)
        if reusable_stale_cache:
            logger.warning("CPI refresh failed; retaining the last validated cache generation: %s", type(e).__name__)
            return path
        raise RuntimeError(f"Failed to download CPI data: {e}")


class MarginRateUnavailable(RuntimeError):
    pass


def fetch_margin_rate(currency: str = "EUR", broker_spread: float = 0.01) -> dict:
    """Benchmark from FRED ECBDFR (EUR) or FEDFUNDS (USD) plus the broker spread."""
    import tempfile

    SERIES = {
        "EUR": "ECBDFR",
        "USD": "FEDFUNDS",
    }
    series_id = SERIES.get(currency.upper())
    if series_id is None:
        raise ValueError("currency must be EUR or USD")

    try:
        url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}"
        fd, tmp_path = tempfile.mkstemp(suffix=".csv")
        os.close(fd)
        try:
            _download_url_to_file(url, tmp_path)
            df = pd.read_csv(tmp_path)
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)

        col_map = {}
        for col in df.columns:
            cl = col.lower()
            if cl in ("date", "observation_date"):
                col_map[col] = "Date"
            elif cl == series_id.lower() or cl == "value":
                col_map[col] = "Value"
        df = df.rename(columns=col_map)
        if "Date" not in df.columns or "Value" not in df.columns:
            df.columns = ["Date", "Value"] + list(df.columns[2:])

        fred_missing_marker = "."
        df = df[df["Value"] != fred_missing_marker]
        df["Value"] = df["Value"].astype(float)
        benchmark_percent = float(df["Value"].iloc[-1])
        if not math.isfinite(benchmark_percent):
            raise ValueError("FRED benchmark is not finite")
        benchmark = benchmark_percent / 100.0
        as_of = str(df["Date"].iloc[-1])
    except Exception as exc:
        raise MarginRateUnavailable from exc

    return {
        "benchmark": round(benchmark, 4),
        "spread": round(broker_spread, 4),
        "total": round(benchmark + broker_spread, 4),
        "source": f"FRED {series_id}",
        "as_of": as_of,
        "currency": currency.upper(),
    }


def _fx_unavailable_result() -> dict[str, object]:
    return {
        "valid": False,
        "error_code": "provider_unavailable",
        "error": "FX rate provider is unavailable. Retry later.",
    }


def _public_fx_rate(rate: float) -> float:
    return float(rate)


def _select_as_of_close(hist: pd.DataFrame | None, target_day) -> tuple[float, str] | None:
    if hist is None or len(hist) == 0:
        return None
    sub = hist[hist.index.date <= target_day]
    if len(sub) == 0:
        return None
    for idx in range(len(sub) - 1, -1, -1):
        try:
            rate = float(sub["Close"].iloc[idx])
        except (TypeError, ValueError):
            continue
        if math.isfinite(rate) and rate > 0.0:
            return rate, sub.index[idx].strftime("%Y-%m-%d")
    return None


def fetch_fx_rate(base: str, target: str, as_of: str | None = None) -> dict[str, object]:
    from datetime import date as _date
    from datetime import timedelta

    target_day = None
    if as_of:
        try:
            target_day = _date.fromisoformat(as_of)
        except ValueError:
            return {"valid": False, "error": f"Invalid date: {as_of}"}
        today = _date.today()
        if target_day > today:
            target_day = today

    if base == target:
        return {"valid": True, "rate": 1.0, "date": (target_day or _date.today()).isoformat()}
    pair = f"{base}{target}=X"
    try:
        import yfinance as yf

        t = yf.Ticker(pair)
        if target_day:
            exclusive_end = (target_day + timedelta(days=1)).isoformat()
            for lookback_days in (10, 30, 90, 370):
                start = (target_day - timedelta(days=lookback_days)).isoformat()
                hist = t.history(start=start, end=exclusive_end)
                picked = _select_as_of_close(hist, target_day)
                if picked is not None:
                    rate, dt = picked
                    return {"valid": True, "rate": _public_fx_rate(rate), "date": dt}
            return _fx_unavailable_result()
        hist = t.history(period="5d")
        if hist.empty:
            return _fx_unavailable_result()
        rate = float(hist["Close"].iloc[-1])
        if not math.isfinite(rate) or rate <= 0.0:
            return _fx_unavailable_result()
        dt = hist.index[-1].strftime("%Y-%m-%d")
        return {"valid": True, "rate": _public_fx_rate(rate), "date": dt}
    except Exception as exc:
        logger.warning("FX provider request failed for %s/%s: %s", base, target, type(exc).__name__)
        return _fx_unavailable_result()
