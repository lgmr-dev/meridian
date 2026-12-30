from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
from datetime import datetime, timedelta, timezone
from io import StringIO
from pathlib import Path

import pandas as pd
import requests

CACHE_TTL_HOURS = 24
CACHE_DIR = "cache/indices"
INDEX_CACHE_SCHEMA_VERSION = 2
INDEX_PARSER_VERSION = "wikipedia-constituent-table-v5"
INDEX_SOURCES = {
    "sp500": "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
    "nasdaq100": "https://en.wikipedia.org/wiki/Nasdaq-100",
}
INDEX_MEMBERSHIP_BOUNDS = {
    "sp500": (500, 550),
    "nasdaq100": (100, 110),
}
INDEX_TABLE_COLUMNS = {
    "sp500": frozenset({"Symbol", "Security", "GICS Sector"}),
    "nasdaq100": frozenset({"Ticker", "Company", "GICS Sector"}),
}
FII_MANAGER_ARTIFACT_SCHEMA_VERSION = 1
FII_MANAGER_ARTIFACT_VERSION = "fii-manager-universe-v1"
FII_MANAGER_SOURCE = "repository-curated manager subsets"
_INDEX_TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9.^-]{0,19}$")
_FII_MANAGER_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9 .&-]{0,63}$")

FII_MANAGERS: dict[str, list[str]] = {
    "Patria": [
        "HGLG11",
        "HGRE11",
        "HGBS11",
        "HGRU11",
        "HGPO11",
        "HGCR11",
        "HGFF11",
    ],
    "Kinea": [
        "KNRI11",
        "KNIP11",
        "KNCR11",
        "KNHY11",
        "KNSC11",
        "KNCA11",
        "KFOF11",
    ],
    "Vinci": [
        "VISC11",
        "VILG11",
        "VINO11",
        "VGIP11",
        "VGIR11",
        "VCJR11",
    ],
    "XP": [
        "XPML11",
        "XPLG11",
        "XPCI11",
        "XPIN11",
        "XPPR11",
        "MXRF11",
        "XPSF11",
    ],
}


def _normalized_fii_managers(managers: object) -> dict[str, list[str]] | None:
    if (
        not isinstance(managers, dict)
        or not managers
        or len(managers) > 100
        or not all(isinstance(manager, str) for manager in managers)
    ):
        return None
    normalized: dict[str, list[str]] = {}
    for manager in sorted(managers):
        tickers = managers[manager]
        if (
            not isinstance(manager, str)
            or _FII_MANAGER_NAME_RE.fullmatch(manager) is None
            or not _valid_index_tickers(tickers)
        ):
            return None
        normalized[manager] = sorted(tickers)
    return normalized


def _fii_manager_artifact_payload(managers: dict[str, list[str]]) -> dict:
    return {
        "schema_version": FII_MANAGER_ARTIFACT_SCHEMA_VERSION,
        "artifact_version": FII_MANAGER_ARTIFACT_VERSION,
        "source": FII_MANAGER_SOURCE,
        "status": "curated_subset",
        "completeness": "not_claimed",
        "managers": managers,
    }


def get_fii_manager_artifact() -> dict:
    managers = _normalized_fii_managers(FII_MANAGERS)
    if managers is None:
        raise RuntimeError("Repository FII manager membership is malformed")
    payload = _fii_manager_artifact_payload(managers)
    return {
        "managers": managers,
        "provenance": {
            key: payload[key] for key in ("schema_version", "artifact_version", "source", "status", "completeness")
        }
        | {
            "manager_count": len(managers),
            "membership_count": sum(len(tickers) for tickers in managers.values()),
            "artifact_sha256": _index_payload_sha256(payload),
        },
    }


def validate_fii_manager_universe_evidence(value: object) -> bool:
    expected_fields = {
        "schema_version",
        "artifact_version",
        "source",
        "status",
        "completeness",
        "manager_count",
        "membership_count",
        "artifact_sha256",
        "managers",
        "selected_managers",
    }
    if not isinstance(value, dict) or set(value) != expected_fields:
        return False
    managers = _normalized_fii_managers(value.get("managers"))
    selected = value.get("selected_managers")
    if (
        managers is None
        or value.get("managers") != managers
        or value.get("schema_version") != FII_MANAGER_ARTIFACT_SCHEMA_VERSION
        or value.get("artifact_version") != FII_MANAGER_ARTIFACT_VERSION
        or value.get("source") != FII_MANAGER_SOURCE
        or value.get("status") != "curated_subset"
        or value.get("completeness") != "not_claimed"
        or value.get("manager_count") != len(managers)
        or value.get("membership_count") != sum(len(tickers) for tickers in managers.values())
        or not isinstance(selected, list)
        or not selected
        or len(selected) != len(set(selected))
        or any(manager not in managers for manager in selected)
    ):
        return False
    return value.get("artifact_sha256") == _index_payload_sha256(_fii_manager_artifact_payload(managers))


def _cache_path(data_dir: str, index_name: str) -> Path:
    return Path(data_dir) / CACHE_DIR / f"{index_name}.json"


def _index_cache_payload(index_name: str, tickers: list[str], fetched_at: str) -> dict:
    return {
        "schema_version": INDEX_CACHE_SCHEMA_VERSION,
        "index": index_name,
        "source": INDEX_SOURCES[index_name],
        "parser_version": INDEX_PARSER_VERSION,
        "fetched_at": fetched_at,
        "cache_ttl_hours": CACHE_TTL_HOURS,
        "tickers": tickers,
    }


def _index_payload_sha256(payload: dict) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _validated_cache_envelope(value: object, index_name: str) -> dict | None:
    if not isinstance(value, dict) or set(value) != {
        "schema_version",
        "index",
        "source",
        "parser_version",
        "fetched_at",
        "cache_ttl_hours",
        "tickers",
        "artifact_sha256",
    }:
        return None
    if index_name not in INDEX_SOURCES:
        return None
    tickers = value.get("tickers")
    payload = _index_cache_payload(index_name, tickers, value.get("fetched_at"))
    if (
        value.get("schema_version") != INDEX_CACHE_SCHEMA_VERSION
        or value.get("index") != index_name
        or value.get("source") != INDEX_SOURCES[index_name]
        or value.get("parser_version") != INDEX_PARSER_VERSION
        or value.get("cache_ttl_hours") != CACHE_TTL_HOURS
        or not _valid_index_universe(index_name, tickers)
        or value.get("artifact_sha256") != _index_payload_sha256(payload)
    ):
        return None
    try:
        fetched_at = datetime.fromisoformat(str(value["fetched_at"]).replace("Z", "+00:00"))
    except ValueError:
        return None
    if fetched_at.tzinfo is None:
        return None
    age = datetime.now(timezone.utc) - fetched_at.astimezone(timezone.utc)
    if age < timedelta(0) or age > timedelta(hours=CACHE_TTL_HOURS):
        return None
    return value


def _read_cached_envelope(data_dir: str, index_name: str) -> dict | None:
    path = _cache_path(data_dir, index_name)
    if not path.exists():
        return None
    try:
        return _validated_cache_envelope(json.loads(path.read_text()), index_name)
    except (OSError, ValueError):
        return None


def _read_cached_index(data_dir: str, index_name: str) -> list[str] | None:
    envelope = _read_cached_envelope(data_dir, index_name)
    return list(envelope["tickers"]) if envelope is not None else None


def _write_cached_index(data_dir: str, index_name: str, tickers: list[str]):
    if index_name not in INDEX_SOURCES or not _valid_index_universe(index_name, tickers):
        raise ValueError("Cannot cache an invalid index universe")
    path = _cache_path(data_dir, index_name)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = _index_cache_payload(index_name, tickers, datetime.now(timezone.utc).isoformat())
    envelope = {**payload, "artifact_sha256": _index_payload_sha256(payload)}
    fd, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(envelope, handle, sort_keys=True, separators=(",", ":"))
            handle.write("\n")
        os.replace(temporary_name, path)
    finally:
        Path(temporary_name).unlink(missing_ok=True)


def _clean_ticker_values(values: pd.Series) -> list[str]:
    tickers = values.astype("string").str.strip().str.upper()
    source_values = [ticker for ticker in tickers.dropna().tolist() if isinstance(ticker, str) and ticker]
    if len(source_values) != len(set(source_values)):
        raise ValueError("Index constituent table contains duplicate ticker symbols")
    cleaned = sorted(source_values)
    if not _valid_index_tickers(cleaned):
        raise ValueError("Index constituent table contains invalid or no ticker symbols")
    return cleaned


def _valid_index_tickers(tickers: object) -> bool:
    return (
        isinstance(tickers, list)
        and bool(tickers)
        and len(tickers) == len(set(tickers))
        and all(isinstance(ticker, str) and _INDEX_TICKER_RE.fullmatch(ticker) for ticker in tickers)
    )


def _valid_index_universe(index_name: object, tickers: object) -> bool:
    if (
        not isinstance(index_name, str)
        or index_name not in INDEX_MEMBERSHIP_BOUNDS
        or not _valid_index_tickers(tickers)
    ):
        return False
    minimum, maximum = INDEX_MEMBERSHIP_BOUNDS[index_name]
    return minimum <= len(tickers) <= maximum


def _parse_index_tables(index_name: str, tables: list[pd.DataFrame]) -> list[str]:
    required = INDEX_TABLE_COLUMNS[index_name]
    matches = [table for table in tables if required.issubset(set(table.columns))]
    if len(matches) != 1:
        raise ValueError(f"Could not identify one complete {index_name} constituent table")
    ticker_column = "Symbol" if index_name == "sp500" else "Ticker"
    tickers = _clean_ticker_values(matches[0][ticker_column])
    if not _valid_index_universe(index_name, tickers):
        minimum, maximum = INDEX_MEMBERSHIP_BOUNDS[index_name]
        raise ValueError(
            f"{index_name} constituent membership count {len(tickers)} is outside "
            f"the supported complete range {minimum}-{maximum}"
        )
    return tickers


def validate_index_universe_evidence(value: object) -> bool:
    if not isinstance(value, dict) or set(value) != {
        "schema_version",
        "index",
        "source",
        "parser_version",
        "fetched_at",
        "cache_ttl_hours",
        "status",
        "membership_count",
        "artifact_sha256",
        "tickers",
    }:
        return False
    index_name = value.get("index")
    tickers = value.get("tickers")
    if (
        index_name not in INDEX_SOURCES
        or value.get("status") != "observed"
        or value.get("membership_count") != len(tickers or [])
    ):
        return False
    envelope = {
        key: value.get(key)
        for key in (
            "schema_version",
            "index",
            "source",
            "parser_version",
            "fetched_at",
            "cache_ttl_hours",
            "tickers",
            "artifact_sha256",
        )
    }
    return _validated_cache_envelope(envelope, index_name) is not None


_HEADERS = {"User-Agent": "Mozilla/5.0 (MeridianPlanner/1.0)"}


def _fetch_html(url: str) -> str:
    resp = requests.get(url, headers=_HEADERS, timeout=15)
    resp.raise_for_status()
    return resp.text


def fetch_sp500(data_dir: str = "./data") -> list[str]:
    cached = _read_cached_index(data_dir, "sp500")
    if cached:
        return cached

    try:
        html = _fetch_html(INDEX_SOURCES["sp500"])
        tables = pd.read_html(StringIO(html))
        tickers = _parse_index_tables("sp500", tables)
    except Exception:
        raise
    _write_cached_index(data_dir, "sp500", tickers)
    return tickers


def fetch_nasdaq100(data_dir: str = "./data") -> list[str]:
    cached = _read_cached_index(data_dir, "nasdaq100")
    if cached:
        return cached

    try:
        html = _fetch_html(INDEX_SOURCES["nasdaq100"])
        tables = pd.read_html(StringIO(html))
        tickers = _parse_index_tables("nasdaq100", tables)
        _write_cached_index(data_dir, "nasdaq100", tickers)
        return tickers
    except Exception:
        raise


def get_fii_managers() -> dict[str, list[str]]:
    return get_fii_manager_artifact()["managers"]


def get_index_provenance(data_dir: str, index_name: str, expected_tickers: list[str] | None = None) -> dict:
    if index_name not in INDEX_SOURCES:
        raise ValueError(f"Unknown index: {index_name}")
    envelope = _read_cached_envelope(data_dir, index_name)
    if envelope is None:
        raise RuntimeError(f"Index cache is missing or invalid after fetching {index_name}")
    if expected_tickers is not None and envelope["tickers"] != expected_tickers:
        raise RuntimeError(f"Index cache changed while fetching {index_name}")
    return {
        "schema_version": envelope["schema_version"],
        "index": envelope["index"],
        "source": envelope["source"],
        "parser_version": envelope["parser_version"],
        "status": "observed",
        "fetched_at": envelope["fetched_at"],
        "cache_ttl_hours": envelope["cache_ttl_hours"],
        "membership_count": len(envelope["tickers"]),
        "artifact_sha256": envelope["artifact_sha256"],
    }
