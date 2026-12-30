import hashlib
import json
import re as _re
import sys
from collections.abc import Collection
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from server.platform import runtime
from server.platform.lazy import _LazyCallable, _LazyModule
from server.platform.market_data import access as market_access


def _load_engine():
    from server.features.retirement import engine

    return engine


_engine = _LazyModule(_load_engine)
_ticker_csv_path = _LazyCallable(market_access._downloads, "_ticker_csv_path")
_ticker_csv_write_path = _LazyCallable(market_access._downloads, "_ticker_csv_write_path")
_inflation_csv_path = _LazyCallable(market_access._downloads, "_inflation_csv_path")
_effective_ticker_data_source = _LazyCallable(market_access._downloads, "_effective_ticker_data_source")
_read_ticker_manifest = _LazyCallable(market_access._downloads, "_read_ticker_manifest")
_require_usd_price_currencies = _LazyCallable(_engine, "_require_usd_price_currencies")
_validate_cached_ticker_artifact = _LazyCallable(market_access._downloads, "_validate_cached_ticker_artifact")


_STRATEGY_PROVENANCE_SCHEMA = 3
_STRATEGY_SOURCE_MANIFEST = Path("desktop/strategy-source-manifest.json")
_STRATEGY_WORKFLOWS = frozenset({"backtest", "optimize", "explore"})


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _sha256_strategy_source_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def _canonical_sha256(value: Any) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _strategy_runtime_root() -> Path:
    if getattr(sys, "frozen", False):
        bundle_root = getattr(sys, "_MEIPASS", None)
        if not isinstance(bundle_root, str) or not bundle_root:
            raise RuntimeError("Frozen Strategy backend has no PyInstaller asset root")
        return Path(bundle_root)
    return Path(__file__).resolve().parents[3]


def _load_strategy_source_manifest() -> dict[str, Any]:
    runtime_root = _strategy_runtime_root()
    manifest_path = runtime_root / _STRATEGY_SOURCE_MANIFEST
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise RuntimeError(f"Strategy source manifest is missing: {manifest_path}") from exc
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Strategy source manifest is unreadable: {manifest_path}") from exc
    if not isinstance(raw, dict):
        raise RuntimeError("Strategy source manifest must be a JSON object")

    manifest_sha256 = raw.get("manifest_sha256")
    if not isinstance(manifest_sha256, str) or _re.fullmatch(r"[0-9a-f]{64}", manifest_sha256) is None:
        raise RuntimeError("Strategy source manifest has an invalid manifest_sha256")
    payload = {key: value for key, value in raw.items() if key != "manifest_sha256"}
    if _canonical_sha256(payload) != manifest_sha256:
        raise RuntimeError("Strategy source manifest failed its integrity check")
    if type(raw.get("schema_version")) is not int or raw["schema_version"] != 1:
        raise RuntimeError("Strategy source manifest has an unsupported schema_version")

    workflows = raw.get("workflows")
    files = raw.get("files")
    if not isinstance(workflows, dict) or set(workflows) != _STRATEGY_WORKFLOWS:
        raise RuntimeError("Strategy source manifest has an invalid workflow set")
    if not isinstance(files, dict):
        raise RuntimeError("Strategy source manifest files must be an object")

    referenced: set[str] = set()
    for workflow, names in workflows.items():
        if not isinstance(names, list) or not names:
            raise RuntimeError(f"Strategy source manifest workflow {workflow!r} has no source list")
        if len(names) != len(set(names)):
            raise RuntimeError(f"Strategy source manifest workflow {workflow!r} contains duplicate sources")
        for name in names:
            if not isinstance(name, str) or not name.startswith("server/") or "\\" in name or ".." in Path(name).parts:
                raise RuntimeError(f"Strategy source manifest contains an invalid source path: {name!r}")
            referenced.add(name)
    if set(files) != referenced:
        raise RuntimeError("Strategy source manifest file hashes do not match its workflow sources")
    for name, source_sha256 in files.items():
        if not isinstance(source_sha256, str) or _re.fullmatch(r"[0-9a-f]{64}", source_sha256) is None:
            raise RuntimeError(f"Strategy source manifest has an invalid hash for {name!r}")

    frozen = bool(getattr(sys, "frozen", False))
    if not frozen:
        for name, expected_sha256 in files.items():
            source_path = runtime_root / name
            try:
                actual_sha256 = _sha256_strategy_source_file(source_path)
            except FileNotFoundError as exc:
                raise RuntimeError(f"Strategy source file is missing: {name}") from exc
            if actual_sha256 != expected_sha256:
                raise RuntimeError(
                    f"Strategy source manifest is stale for {name}; run desktop/generate-strategy-source-manifest.py"
                )
    return raw


def _strategy_source_snapshot(workflow: Literal["backtest", "optimize", "explore"]) -> dict[str, Any]:
    manifest = _load_strategy_source_manifest()
    source_files = [{"name": name, "sha256": manifest["files"][name]} for name in manifest["workflows"][workflow]]
    source_snapshot = {
        "manifest_sha256": manifest["manifest_sha256"],
        "files": source_files,
    }
    source_snapshot["sha256"] = _canonical_sha256(source_snapshot)
    return source_snapshot


def _strategy_data_candidates(
    data_dir: str | Path,
    tickers: list[str],
    data_source: str,
    denomination: str,
    workflow: Literal["backtest", "optimize", "explore"] = "backtest",
) -> list[tuple[str, Path]]:
    root = Path(data_dir)
    candidates: list[tuple[str, Path]] = []
    for ticker in sorted(set(tickers)):
        effective_source = _effective_ticker_data_source(ticker, data_source)
        ticker_path = Path(_ticker_csv_path(str(root), ticker, effective_source))
        candidates.extend(
            [
                (f"{effective_source}:{ticker}", ticker_path),
                (f"{effective_source}:{ticker}:manifest", Path(f"{ticker_path}.manifest.json")),
            ]
        )
    if workflow != "explore" and denomination == "USD":
        candidates.append(("inflation:CPI", Path(_inflation_csv_path(str(root)))))
    if denomination == "EUR":
        inflation_dir = root / "cache" / "inflation"
        candidates.append(("fx:USD_PER_EUR", inflation_dir / "eurusd_month_end_history.csv"))
        if workflow != "explore":
            candidates.append(("inflation:HICP", inflation_dir / "hicp_history.csv"))
    return candidates


def _strategy_data_snapshot(
    tickers: list[str],
    data_source: str,
    denomination: str,
    *,
    workflow: Literal["backtest", "optimize", "explore"] = "backtest",
    data_dir: str | Path | None = None,
) -> dict[str, Any]:
    snapshot_dir = Path(data_dir) if data_dir is not None else Path(runtime.get_data_dir())
    candidates = _strategy_data_candidates(snapshot_dir, tickers, data_source, denomination, workflow)
    price_currencies: dict[str, str] = {}
    provider_plugins: dict[str, dict] = {}
    for ticker in sorted(set(tickers)):
        effective_source = _effective_ticker_data_source(ticker, data_source)
        ticker_path = Path(_ticker_csv_path(str(snapshot_dir), ticker, effective_source))
        manifest_path = Path(f"{ticker_path}.manifest.json")
        if ticker_path.is_file() and manifest_path.is_file():
            manifest = _read_ticker_manifest(str(ticker_path), ticker, effective_source)
            price_currency = manifest["price_currency"]
            _require_usd_price_currencies([ticker], {ticker: price_currency})
            price_currencies[f"{effective_source}:{ticker}"] = price_currency
            if "provider_plugin" in manifest:
                provider_plugins[f"{effective_source}:{ticker}"] = manifest["provider_plugin"]

    files = []
    missing = []
    for logical_name, path in candidates:
        if not path.is_file():
            missing.append(logical_name)
            continue
        artifact = {
            "name": logical_name,
            "sha256": _sha256_file(path),
            "size_bytes": path.stat().st_size,
        }
        if logical_name in price_currencies:
            artifact["price_currency"] = price_currencies[logical_name]
        if logical_name in provider_plugins:
            artifact["provider_plugin"] = provider_plugins[logical_name]
        files.append(artifact)
    snapshot = {"files": files, "missing": missing}
    snapshot["sha256"] = _canonical_sha256(snapshot)
    return snapshot


def _snapshot_destination(source_root: Path, snapshot_root: Path, source: Path) -> Path:
    try:
        relative = source.resolve().relative_to(source_root.resolve())
    except ValueError as exc:
        raise RuntimeError(f"Strategy data artifact escaped the configured data directory: {source}") from exc
    destination = snapshot_root / relative
    destination.parent.mkdir(parents=True, exist_ok=True)
    return destination


def _copy_verified_ticker_pair(
    source_root: Path,
    snapshot_root: Path,
    ticker_path: Path,
    *,
    ticker: str,
    data_source: str,
    allow_missing: bool,
    provider_plugin: dict[str, str] | None = None,
) -> None:
    from server.platform.market_data.downloads import STRATEGY_HISTORY_START

    manifest_path = Path(f"{ticker_path}.manifest.json")
    if not ticker_path.exists() and not manifest_path.exists():
        if allow_missing:
            return
        raise RuntimeError(f"Required Strategy cache artifact is missing for {ticker_path.name}")

    for _attempt in range(3):
        try:
            manifest_before = manifest_path.read_bytes()
            ticker_bytes = ticker_path.read_bytes()
            manifest_after = manifest_path.read_bytes()
        except FileNotFoundError:
            continue
        if manifest_before != manifest_after:
            continue
        try:
            manifest = json.loads(manifest_before)
        except (TypeError, ValueError):
            continue
        if not isinstance(manifest, dict):
            continue
        if manifest.get("csv_sha256") != hashlib.sha256(ticker_bytes).hexdigest():
            continue
        if provider_plugin is not None and manifest.get("provider_plugin") != provider_plugin:
            if allow_missing:
                return
            raise RuntimeError(
                f"Strategy cache artifact {ticker_path.name} comes from another plug-in version than this request"
            )

        snapshot_ticker = Path(_ticker_csv_write_path(str(snapshot_root), ticker, data_source))
        snapshot_manifest = Path(f"{snapshot_ticker}.manifest.json")
        snapshot_ticker.write_bytes(ticker_bytes)
        snapshot_manifest.write_bytes(manifest_before)
        try:
            _validate_cached_ticker_artifact(
                str(snapshot_ticker),
                ticker,
                data_source,
                STRATEGY_HISTORY_START,
            )
            price_currency = _read_ticker_manifest(str(snapshot_ticker), ticker, data_source)["price_currency"]
            _require_usd_price_currencies([ticker], {ticker: price_currency})
        except ValueError:
            snapshot_ticker.unlink(missing_ok=True)
            snapshot_manifest.unlink(missing_ok=True)
            if allow_missing:
                return
            raise
        return

    if allow_missing:
        return
    raise RuntimeError(f"Could not capture a coherent Strategy cache generation for {ticker_path.name}")


def _copy_strategy_data_artifacts(
    source_data_dir: str | Path,
    snapshot_data_dir: str | Path,
    tickers: list[str],
    data_source: str,
    denomination: str,
    *,
    workflow: Literal["backtest", "optimize", "explore"] = "backtest",
    allow_missing_tickers: Collection[str] = (),
    provider: object | None = None,
) -> None:
    source_root = Path(source_data_dir)
    snapshot_root = Path(snapshot_data_dir)
    allowed_missing = frozenset(allow_missing_tickers)
    for ticker in sorted(set(tickers)):
        effective_source = _effective_ticker_data_source(ticker, data_source)
        ticker_path = Path(_ticker_csv_path(str(source_root), ticker, effective_source))
        _copy_verified_ticker_pair(
            source_root,
            snapshot_root,
            ticker_path,
            ticker=ticker,
            data_source=effective_source,
            allow_missing=ticker in allowed_missing,
            provider_plugin=(
                provider.provider_plugin if provider is not None and effective_source == provider.provider_id else None
            ),
        )

    auxiliary = _strategy_data_candidates(source_root, [], data_source, denomination, workflow)
    for _logical_name, source in auxiliary:
        if not source.exists():
            raise RuntimeError(f"Required Strategy data artifact is missing: {source.name}")
        try:
            content = source.read_bytes()
        except FileNotFoundError as exc:
            raise RuntimeError(f"Strategy data artifact changed while being snapshotted: {source.name}") from exc
        _snapshot_destination(source_root, snapshot_root, source).write_bytes(content)


def _strategy_provenance(
    workflow: Literal["backtest", "optimize", "explore"],
    request_model: BaseModel,
    data_tickers: list[str],
    seeds: dict[str, int],
    *,
    effective_tickers: list[str] | None = None,
    data_dir: str | Path | None = None,
) -> dict[str, Any]:
    request_payload = request_model.model_dump(mode="json")
    return {
        "schema_version": _STRATEGY_PROVENANCE_SCHEMA,
        "workflow": workflow,
        "effective_tickers": list(dict.fromkeys(data_tickers if effective_tickers is None else effective_tickers)),
        "request": request_payload,
        "request_sha256": _canonical_sha256(request_payload),
        "source": _strategy_source_snapshot(workflow),
        "data": _strategy_data_snapshot(
            data_tickers,
            str(request_payload["data_source"]),
            str(request_payload["denomination"]),
            workflow=workflow,
            data_dir=data_dir,
        ),
        "random_seeds": seeds,
    }
