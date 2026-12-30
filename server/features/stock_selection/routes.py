import asyncio
import hashlib
import json
import logging
import threading
import time
import uuid
from collections.abc import Callable
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator
from starlette.concurrency import run_in_threadpool

from server.features.stock_selection.ticker_validation import validate_ticker
from server.platform import data_source as data_source_rules
from server.platform import runtime, ticker_rules, worker_tasks
from server.platform.lazy import _LazyCallable, _LazyModule
from server.platform.market_data.provider import MarketDataFault
from server.plugins import market as market_plugins
from server.stock_selection_contract import StockSelectionAbandoned, validated_stock_selection_ticker_identity

logger = logging.getLogger(__name__)

router = APIRouter()

TICKER_VALIDATION_UNAVAILABLE = "Ticker validation is unavailable"


ScreeningEngine = None


def _load_valuation():
    from server.features.stock_selection import valuation

    return valuation


def _load_index_constituents():
    from server.features.stock_selection import index_constituents

    return index_constituents


def _load_stock_screening():
    from server.features.stock_selection import stock_screening

    return stock_screening


_valuation = _LazyModule(_load_valuation)
_index_constituents = _LazyModule(_load_index_constituents)
_stock_screening = _LazyModule(_load_stock_screening)
ValuationConfig = _LazyCallable(_valuation, "ValuationConfig")
ValuationEngine = _LazyCallable(_valuation, "ValuationEngine")
normalize_ticker = _LazyCallable(_valuation, "normalize_ticker")
fetch_nasdaq100 = _LazyCallable(_index_constituents, "fetch_nasdaq100")
fetch_sp500 = _LazyCallable(_index_constituents, "fetch_sp500")
get_fii_manager_artifact = _LazyCallable(_index_constituents, "get_fii_manager_artifact")
get_index_provenance = _LazyCallable(_index_constituents, "get_index_provenance")
validate_index_universe_evidence = _LazyCallable(_index_constituents, "validate_index_universe_evidence")
fetch_fii_market_params = _LazyCallable(_stock_screening, "fetch_fii_market_params")


class StockSelectionRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    request_id: str = Field(
        default_factory=lambda: str(uuid.uuid4()),
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9-]+$",
    )


STOCK_SELECTION_MAX_TICKERS = 1000


class IndexUniverseProvenanceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schema_version: Literal[2]
    index: Literal["sp500", "nasdaq100"]
    source: str = Field(min_length=1, max_length=500)
    parser_version: Literal["wikipedia-constituent-table-v5"]
    fetched_at: str = Field(min_length=1, max_length=64)
    cache_ttl_hours: Literal[24]
    status: Literal["observed"]
    membership_count: int = Field(strict=True, gt=0, le=STOCK_SELECTION_MAX_TICKERS)
    artifact_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    tickers: list[str] = Field(min_length=1, max_length=STOCK_SELECTION_MAX_TICKERS)

    @model_validator(mode="after")
    def validate_artifact(self) -> "IndexUniverseProvenanceRequest":
        from server.features.stock_selection.index_constituents import validate_index_universe_evidence

        if not validate_index_universe_evidence(self.model_dump(mode="json")):
            raise ValueError("index universe provenance is invalid or stale")
        return self


class FIIManagerUniverseProvenanceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schema_version: Literal[1]
    artifact_version: Literal["fii-manager-universe-v1"]
    source: Literal["repository-curated manager subsets"]
    status: Literal["curated_subset"]
    completeness: Literal["not_claimed"]
    manager_count: int = Field(strict=True, gt=0, le=100)
    membership_count: int = Field(strict=True, gt=0, le=STOCK_SELECTION_MAX_TICKERS)
    artifact_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    managers: dict[str, list[str]] = Field(min_length=1, max_length=100)
    selected_managers: list[str] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def validate_artifact(self) -> "FIIManagerUniverseProvenanceRequest":
        from server.features.stock_selection.index_constituents import validate_fii_manager_universe_evidence

        if not validate_fii_manager_universe_evidence(self.model_dump(mode="json")):
            raise ValueError("FII manager universe provenance is invalid")
        return self


class FIIMarketParamsRequest(StockSelectionRequestModel):
    coe_10y: float | None = Field(default=None, strict=True, ge=0.0, le=0.50, allow_inf_nan=False)
    coe_5y: float | None = Field(default=None, strict=True, ge=0.0, le=0.50, allow_inf_nan=False)
    coe_damo: float | None = Field(default=None, strict=True, ge=0.0, le=0.50, allow_inf_nan=False)
    beta_re: float | None = Field(default=None, strict=True, ge=-5.0, le=10.0, allow_inf_nan=False)
    perpetual_growth: float | None = Field(default=None, strict=True, ge=-0.05, le=0.10, allow_inf_nan=False)

    request_id: str | None = Field(default=None, exclude=True)


class ScreenRequest(StockSelectionRequestModel):
    tickers: list[str] = Field(min_length=1, max_length=STOCK_SELECTION_MAX_TICKERS)
    force_refresh: StrictBool = False
    fii_params: FIIMarketParamsRequest | None = None
    sma_periods: int = Field(default=3, strict=True, ge=2, le=20)
    data_source: Literal["yfinance", "sharadar"] = "yfinance"
    index_universe_provenance: list[IndexUniverseProvenanceRequest] = Field(default_factory=list, max_length=2)
    fii_manager_universe_provenance: FIIManagerUniverseProvenanceRequest | None = None

    @model_validator(mode="before")
    @classmethod
    def default_analysis_periods_for_provider(cls, data: Any) -> Any:
        if isinstance(data, dict) and "sma_periods" not in data:
            return {
                **data,
                "sma_periods": 10 if data.get("data_source") == "sharadar" else 3,
            }
        return data

    @field_validator("tickers")
    @classmethod
    def validate_tickers(cls, v: list[str]) -> list[str]:
        cleaned = ticker_rules._validate_tickers_regex(v, canonicalize=True)
        out: list[str] = []
        seen: set[str] = set()
        for ticker in cleaned:
            normalized = validated_stock_selection_ticker_identity(normalize_ticker(ticker))
            if normalized not in seen:
                out.append(normalized)
                seen.add(normalized)
        return out

    @field_validator("data_source")
    @classmethod
    def validate_data_source(cls, v: str) -> str:
        return data_source_rules._validate_data_source_value(v)

    @model_validator(mode="after")
    def validate_index_membership(self) -> "ScreenRequest":
        for ticker in self.tickers:
            validated_stock_selection_ticker_identity(ticker, data_source=self.data_source)
        indices = [entry.index for entry in self.index_universe_provenance]
        if len(indices) != len(set(indices)):
            raise ValueError("index universe provenance contains duplicate indices")
        requested = set(self.tickers)
        if any(not set(entry.tickers).issubset(requested) for entry in self.index_universe_provenance):
            raise ValueError("index universe provenance contains tickers outside the screen request")
        fii_evidence = self.fii_manager_universe_provenance
        if fii_evidence is not None and any(
            not {normalize_ticker(ticker) for ticker in fii_evidence.managers[manager]}.issubset(requested)
            for manager in fii_evidence.selected_managers
        ):
            raise ValueError("FII manager universe provenance contains tickers outside the screen request")
        return self


class ValuationRequest(StockSelectionRequestModel):
    tickers: list[str] = Field(min_length=1, max_length=STOCK_SELECTION_MAX_TICKERS)
    perpetual_growth_rate: float = Field(default=0.02, strict=True, ge=-0.05, le=0.10, allow_inf_nan=False)
    projection_years: int = Field(default=5, strict=True, ge=1, le=50)
    br_growth_rate: float = Field(default=0.05, strict=True, ge=-0.05, le=0.20, allow_inf_nan=False)
    undervalued_threshold: float = Field(default=0.85, strict=True, gt=0.0, lt=2.0, allow_inf_nan=False)
    overvalued_threshold: float = Field(default=1.15, strict=True, gt=0.0, lt=2.0, allow_inf_nan=False)
    model_overrides: dict[str, str] = Field(default_factory=dict, max_length=STOCK_SELECTION_MAX_TICKERS)
    data_source: Literal["yfinance", "sharadar"] = "yfinance"
    scenarios_enabled: StrictBool = True

    @field_validator("tickers")
    @classmethod
    def validate_tickers(cls, v: list[str]) -> list[str]:
        cleaned = ticker_rules._validate_tickers_regex(v, canonicalize=True)
        return list(
            dict.fromkeys(validated_stock_selection_ticker_identity(normalize_ticker(ticker)) for ticker in cleaned)
        )

    @field_validator("data_source")
    @classmethod
    def validate_data_source(cls, v: str) -> str:
        return data_source_rules._validate_data_source_value(v)

    @field_validator("model_overrides")
    @classmethod
    def validate_model_overrides(cls, v: dict[str, str]) -> dict[str, str]:
        allowed = {"auto", "fcfe", "ddm", "excess_return"}
        bad_tickers = [
            t
            for t in v
            if not ticker_rules._TICKER_REGEX.match((t or "").upper())
            or len((t or "").upper()) > ticker_rules._MAX_TICKER_LENGTH
        ]
        if bad_tickers:
            raise ValueError(
                f"model_overrides keys must match {ticker_rules._TICKER_REGEX.pattern} — invalid: {bad_tickers[:5]}"
            )
        normalized: dict[str, str] = {}
        for ticker, model in v.items():
            if model not in allowed:
                raise ValueError(f"model_overrides[{ticker!r}] = {model!r} not in {sorted(allowed)}")
            canonical = validated_stock_selection_ticker_identity(normalize_ticker(ticker))
            if canonical in normalized:
                raise ValueError(f"model_overrides contains duplicate canonical ticker {canonical!r}")
            normalized[canonical] = model
        return normalized

    @model_validator(mode="after")
    def validate_threshold_ordering(self) -> "ValuationRequest":
        for ticker in (*self.tickers, *self.model_overrides):
            validated_stock_selection_ticker_identity(ticker, data_source=self.data_source)
        if self.undervalued_threshold >= self.overvalued_threshold:
            raise ValueError(
                f"undervalued_threshold ({self.undervalued_threshold}) must be < "
                f"overvalued_threshold ({self.overvalued_threshold})"
            )
        unknown_overrides = sorted(set(self.model_overrides) - set(self.tickers))
        if unknown_overrides:
            raise ValueError(f"model_overrides reference tickers not present in tickers: {unknown_overrides[:5]}")
        return self


def _stock_selection_cancel_check(cancelled: threading.Event) -> None:
    if cancelled.is_set():
        raise StockSelectionAbandoned("Stock Selection request was abandoned")


def _validate_stock_selection_ticker(
    normalized: str,
    data_source: str,
    provider: Any,
    cancelled: threading.Event,
) -> dict[str, Any]:
    _stock_selection_cancel_check(cancelled)
    result = None
    if data_source == "sharadar":
        from server.features.stock_selection.valuation import detect_asset_type, is_brazilian_fii_candidate

        if is_brazilian_fii_candidate(normalized):
            info = provider.info(normalized, beta=False) or {}
            _stock_selection_cancel_check(cancelled)
            if isinstance(info, dict) and info and detect_asset_type(normalized, info) == "etf":
                result = provider.validate(normalized)
                _stock_selection_cancel_check(cancelled)
        else:
            result = provider.validate(normalized)
            _stock_selection_cancel_check(cancelled)
    if result is None:
        result = validate_ticker(normalized, data_source=data_source, provider=provider)
        _stock_selection_cancel_check(cancelled)
    if result.get("valid") is True:
        from server.stock_selection_contract import validated_security_name

        try:
            result = {**result, "name": validated_security_name(result.get("name"), normalized)}
        except ValueError:
            return {"valid": False, "name": None}
    _stock_selection_cancel_check(cancelled)
    return result


@router.get("/api/validate-ticker")
async def validate_ticker_endpoint(request: Request, ticker: str, data_source: str = "yfinance"):
    if not isinstance(ticker, str) or not ticker:
        raise HTTPException(status_code=422, detail="ticker must be a non-empty string")
    if len(ticker) > ticker_rules._MAX_TICKER_LENGTH:
        raise HTTPException(
            status_code=422,
            detail=f"ticker length must be <= {ticker_rules._MAX_TICKER_LENGTH}",
        )
    canonical = ticker.upper()
    if not ticker_rules._TICKER_REGEX.match(canonical):
        raise HTTPException(status_code=422, detail=f"ticker must match {ticker_rules._TICKER_REGEX.pattern}")
    try:
        data_source = data_source_rules._validate_data_source_value(data_source)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    try:
        normalized = validated_stock_selection_ticker_identity(
            normalize_ticker(canonical),
            data_source=data_source,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    provider = await run_in_threadpool(market_plugins.market_provider, data_source)
    try:
        result = await worker_tasks._await_cooperative_worker(
            request,
            _validate_stock_selection_ticker,
            StockSelectionAbandoned,
            "ticker-validation",
            normalized,
            data_source,
            provider,
        )
    except StockSelectionAbandoned:
        raise asyncio.CancelledError
    except MarketDataFault as exc:
        logger.warning("Ticker validation failed (code=%s, operation=%s)", exc.code, exc.operation)
        raise HTTPException(status_code=exc.status_code, detail=TICKER_VALIDATION_UNAVAILABLE) from exc
    if await request.is_disconnected():
        raise asyncio.CancelledError
    return result


def _stock_request_provenance(req: StockSelectionRequestModel, operation: str) -> dict[str, str | int]:
    payload = req.model_dump(exclude={"request_id"}, mode="json")
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return {
        "schema_version": 1,
        "operation": operation,
        "request_id": req.request_id,
        "request_canonical": canonical,
        "request_sha256": hashlib.sha256(canonical.encode()).hexdigest(),
    }


def _stock_result_provenance(result: dict) -> dict[str, str | int]:
    canonical = json.dumps(
        result,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
        allow_nan=False,
    )
    return {
        "schema_version": 1,
        "result_canonical": canonical,
        "result_sha256": hashlib.sha256(canonical.encode()).hexdigest(),
    }


def _publish_stock_result(result: dict) -> dict:
    return {**result, "result_provenance": _stock_result_provenance(result)}


def _validate_universe_evidence_against_server(req: ScreenRequest) -> None:
    for entry in req.index_universe_provenance:
        expected = get_index_provenance(runtime.get_data_dir(), entry.index, entry.tickers)
        actual = entry.model_dump(exclude={"tickers"}, mode="json")
        if actual != expected:
            raise ValueError("Index universe evidence no longer matches the server cache")
    fii_evidence = req.fii_manager_universe_provenance
    if fii_evidence is not None:
        expected = get_fii_manager_artifact()
        actual_provenance = fii_evidence.model_dump(exclude={"managers", "selected_managers"}, mode="json")
        if fii_evidence.managers != expected["managers"] or actual_provenance != expected["provenance"]:
            raise ValueError("FII manager universe evidence no longer matches the repository artifact")


def _stock_internal_error(label: str, exc: Exception) -> None:
    diagnostic_id = uuid.uuid4().hex[:12]
    logger.error(
        "%s failed (diagnostic_id=%s, exception_type=%s)",
        label,
        diagnostic_id,
        type(exc).__name__,
    )
    raise HTTPException(
        status_code=500,
        detail=f"{label} failed. Diagnostic ID: {diagnostic_id}. See server logs for details.",
    )


def _screening_engine_requires_fii_params(
    engine: Any,
    tickers: list[str],
    *,
    cancel_check: Callable[[], None] | None = None,
) -> bool:
    resolver = getattr(engine, "requires_fii_params", None)
    if not callable(resolver):
        raise ValueError("Stock Selection engine cannot resolve provider asset identity")
    return bool(resolver(tickers, cancel_check=cancel_check))


def _validate_stock_result_cohort(
    results: Any,
    expected_tickers: list[str],
    *,
    operation: Literal["valuation", "screen"],
    requested_data_source: Literal["yfinance", "sharadar"],
    valuation_thresholds: tuple[float, float] | None = None,
    valuation_model_overrides: dict[str, str] | None = None,
    valuation_scenarios_enabled: bool = True,
    valuation_projection_years: int = 5,
    valuation_perpetual_growth_rate: float = 0.02,
    valuation_br_growth_rate: float = 0.05,
    screening_sma_periods: int | None = None,
    screening_fii_params: Any = None,
) -> None:
    if not isinstance(results, dict) or not isinstance(results.get("results"), list):
        raise RuntimeError("Stock Selection engine returned a malformed result envelope")
    if operation == "valuation":
        if valuation_thresholds is None:
            raise RuntimeError("Valuation result validation requires the exact request thresholds")
        try:
            source_fetched_at = datetime.fromisoformat(str(results.get("source_fetched_at", "")).replace("Z", "+00:00"))
        except ValueError as exc:
            raise RuntimeError("Valuation engine omitted the cohort source timestamp") from exc
        if source_fetched_at.tzinfo is None or source_fetched_at.timestamp() > time.time():
            raise RuntimeError("Valuation engine returned an invalid cohort source timestamp")
    elif screening_fii_params is not None:
        from server.features.stock_selection.stock_screening import validate_fii_market_params_dict

        validate_fii_market_params_dict(screening_fii_params.to_dict())
    actual_tickers: list[str] = []
    for row in results["results"]:
        if not isinstance(row, dict) or not isinstance(row.get("ticker"), str):
            raise RuntimeError("Stock Selection engine returned a malformed result row")
        if operation == "valuation":
            from server.features.stock_selection.valuation import validate_valuation_result_dict

            validate_valuation_result_dict(
                row,
                undervalued_threshold=valuation_thresholds[0],
                overvalued_threshold=valuation_thresholds[1],
                expected_model=(valuation_model_overrides or {}).get(row["ticker"], "auto"),
                scenarios_enabled=valuation_scenarios_enabled,
                projection_years=valuation_projection_years,
                perpetual_growth_rate=valuation_perpetual_growth_rate,
                br_growth_rate=valuation_br_growth_rate,
            )
        else:
            from server.features.stock_selection.stock_screening import (
                _screening_cache_identity,
                validate_quality_result_dict,
            )

            expected_provider = "yfinance" if row.get("type") == "fii" else requested_data_source
            if row.get("type") == "fii" and screening_fii_params is None:
                raise RuntimeError("Stock Selection engine omitted the requested FII market identity")
            expected_identity = _screening_cache_identity(
                row["ticker"],
                expected_provider,
                sma_periods=screening_sma_periods,
                fii_params=screening_fii_params if row.get("type") == "fii" else None,
            )
            validate_quality_result_dict(row, expected_identity=expected_identity)
        expected_provider = "yfinance" if row.get("type") == "fii" else requested_data_source
        if not row.get("error") and row.get("data_provenance", {}).get("provider") != expected_provider:
            raise RuntimeError("Stock Selection engine result provider does not match the validated request")
        actual_tickers.append(row["ticker"])
    if actual_tickers != expected_tickers:
        raise RuntimeError("Stock Selection engine result cohort does not match the validated request")
    if operation == "valuation":
        from server.features.stock_selection.valuation import validate_valuation_result_envelope

        validate_valuation_result_envelope(results)
    elif (screening_fii_params is not None) != any(row.get("type") == "fii" for row in results["results"]):
        raise RuntimeError("Stock Selection FII market identity does not match the validated cohort")


@router.post("/api/valuation")
async def valuation(request: Request):
    t_start = time.time()
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON request body")
    try:
        req = ValuationRequest(**body)
    except Exception:
        raise HTTPException(status_code=422, detail="Validation error: invalid Stock Selection valuation request")

    if not req.tickers:
        raise HTTPException(status_code=422, detail="At least one ticker is required")

    provider = await run_in_threadpool(
        market_plugins.market_provider, req.data_source, max_age_hours=market_plugins.VALUATION_MAX_AGE_HOURS
    )
    try:
        cfg = ValuationConfig(
            tickers=req.tickers,
            perpetual_growth_rate=req.perpetual_growth_rate,
            projection_years=req.projection_years,
            br_growth_rate=req.br_growth_rate,
            undervalued_threshold=req.undervalued_threshold,
            overvalued_threshold=req.overvalued_threshold,
            model_overrides=req.model_overrides,
            scenarios_enabled=req.scenarios_enabled,
        )
        engine = ValuationEngine(runtime.get_data_dir(), data_source=req.data_source, provider=provider)
        results = await worker_tasks._await_cooperative_worker(
            request,
            _run_stock_valuation,
            StockSelectionAbandoned,
            "valuation",
            engine,
            cfg,
        )
        _validate_stock_result_cohort(
            results,
            req.tickers,
            operation="valuation",
            requested_data_source=req.data_source,
            valuation_thresholds=(req.undervalued_threshold, req.overvalued_threshold),
            valuation_model_overrides=req.model_overrides,
            valuation_scenarios_enabled=req.scenarios_enabled,
            valuation_projection_years=req.projection_years,
            valuation_perpetual_growth_rate=req.perpetual_growth_rate,
            valuation_br_growth_rate=req.br_growth_rate,
        )
        if await request.is_disconnected():
            raise asyncio.CancelledError
    except HTTPException:
        raise
    except StockSelectionAbandoned:
        raise asyncio.CancelledError
    except Exception as exc:
        _stock_internal_error("Valuation", exc)

    results["elapsed_seconds"] = round(time.time() - t_start, 2)
    provenance = _stock_request_provenance(req, "valuation")
    results["request_id"] = req.request_id
    results["request_provenance"] = provenance
    return JSONResponse(content=results)


@router.get("/api/index-constituents")
def index_constituents(index: str):
    index_name = index.lower().strip()
    try:
        if index_name == "sp500":
            tickers = fetch_sp500(runtime.get_data_dir())
        elif index_name == "nasdaq100":
            tickers = fetch_nasdaq100(runtime.get_data_dir())
        else:
            raise HTTPException(status_code=400, detail="Unknown index. Expected: sp500 or nasdaq100")
        provenance = get_index_provenance(runtime.get_data_dir(), index_name, tickers)
        if not validate_index_universe_evidence({**provenance, "tickers": tickers}):
            raise ValueError("Index universe is incomplete or invalid")
        return {
            "index": index_name,
            "tickers": tickers,
            "count": len(tickers),
            "provenance": provenance,
        }
    except HTTPException:
        raise
    except Exception as exc:
        _stock_internal_error("Index fetch", exc)


@router.get("/api/fii-managers")
def fii_managers():
    return get_fii_manager_artifact()


def _build_fii_params(
    req_params: FIIMarketParamsRequest | None,
    *,
    cancel_check: Callable[[], None] | None = None,
) -> Any:
    if cancel_check is not None:
        cancel_check()
    params = fetch_fii_market_params(runtime.get_data_dir(), cancel_check=cancel_check)
    if cancel_check is not None:
        cancel_check()
    if req_params:
        if req_params.coe_10y is not None:
            params.coe_10y = req_params.coe_10y
            params.provenance["coe_10y"] = {"status": "user_override"}
        if req_params.coe_5y is not None:
            params.coe_5y = req_params.coe_5y
            params.provenance["coe_5y"] = {"status": "user_override"}
        if req_params.coe_damo is not None:
            params.coe_damo = req_params.coe_damo
            params.provenance["coe_damo"] = {"status": "user_override"}
        if req_params.beta_re is not None:
            params.beta_re = req_params.beta_re
            params.provenance["beta_re"] = {"status": "user_override"}
        if req_params.perpetual_growth is not None:
            params.perpetual_growth = req_params.perpetual_growth
            params.provenance["perpetual_growth"] = {"status": "user_override"}
    return params


def _run_stock_valuation(
    engine: Any,
    cfg: ValuationConfig,
    cancelled: threading.Event,
) -> dict[str, Any]:
    def cancel_check() -> None:
        _stock_selection_cancel_check(cancelled)

    cancel_check()
    result = engine.run(cfg, cancel_check=cancel_check)
    cancel_check()
    return result


def _prepare_stock_screening(
    engine: Any,
    req: ScreenRequest,
    cancelled: threading.Event,
) -> Any:
    def cancel_check() -> None:
        _stock_selection_cancel_check(cancelled)

    cancel_check()
    requires_fii_params = _screening_engine_requires_fii_params(
        engine,
        req.tickers,
        cancel_check=cancel_check,
    )
    cancel_check()
    fii_params = _build_fii_params(req.fii_params, cancel_check=cancel_check) if requires_fii_params else None
    cancel_check()
    set_fii_params = getattr(engine, "set_fii_params", None)
    if callable(set_fii_params):
        set_fii_params(fii_params)
    cancel_check()
    return fii_params


def _run_stock_screening(
    engine: Any,
    req: ScreenRequest,
    cancelled: threading.Event,
) -> tuple[dict[str, Any], Any]:
    def cancel_check() -> None:
        _stock_selection_cancel_check(cancelled)

    fii_params = _prepare_stock_screening(engine, req, cancelled)
    cancel_check()
    results = engine.run(
        req.tickers,
        force_refresh=req.force_refresh,
        cancel_check=cancel_check,
    )
    cancel_check()
    return results, fii_params


_STOCK_STREAM_DONE = object()


def _next_stock_screening_item(stream: Any, cancelled: threading.Event) -> Any:
    _stock_selection_cancel_check(cancelled)
    try:
        item = next(stream)
    except StopIteration:
        return _STOCK_STREAM_DONE
    _stock_selection_cancel_check(cancelled)
    return item


@router.post("/api/screen")
async def screen(request: Request):
    t_start = time.time()
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON request body")
    try:
        req = ScreenRequest(**body)
    except Exception:
        raise HTTPException(status_code=422, detail="Validation error: invalid Stock Selection screening request")
    try:
        _validate_universe_evidence_against_server(req)
    except (RuntimeError, ValueError):
        raise HTTPException(status_code=409, detail="Universe membership changed; resolve sources again")

    if not req.tickers:
        raise HTTPException(status_code=422, detail="At least one ticker is required")

    provider = await run_in_threadpool(market_plugins.market_provider, req.data_source)
    fund_provider = await run_in_threadpool(market_plugins.fund_provider)
    try:
        from server.features.stock_selection.stock_screening import ScreeningEngine as DefaultScreeningEngine

        screening_cls = ScreeningEngine or DefaultScreeningEngine
        engine = screening_cls(
            runtime.get_data_dir(),
            fii_params=None,
            sma_periods=req.sma_periods,
            data_source=req.data_source,
            provider=provider,
            fund_provider=fund_provider,
        )
        results, fii_params = await worker_tasks._await_cooperative_worker(
            request,
            _run_stock_screening,
            StockSelectionAbandoned,
            "screening",
            engine,
            req,
        )
        _validate_stock_result_cohort(
            results,
            req.tickers,
            operation="screen",
            requested_data_source=req.data_source,
            screening_sma_periods=req.sma_periods,
            screening_fii_params=fii_params,
        )
        results["results"] = [_publish_stock_result(result) for result in results["results"]]
        if await request.is_disconnected():
            raise asyncio.CancelledError
    except HTTPException:
        raise
    except StockSelectionAbandoned:
        raise asyncio.CancelledError
    except Exception as exc:
        _stock_internal_error("Screening", exc)

    results["elapsed_seconds"] = round(time.time() - t_start, 2)
    results["fii_market_data"] = fii_params.to_dict() if fii_params is not None else None
    provenance = _stock_request_provenance(req, "screen")
    results["request_id"] = req.request_id
    results["request_provenance"] = provenance
    return JSONResponse(content=results)


@router.post("/api/screen-stream")
async def screen_stream(request: Request):
    import json as _json

    t_start = time.time()
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON request body")
    try:
        req = ScreenRequest(**body)
    except Exception:
        raise HTTPException(status_code=422, detail="Validation error: invalid Stock Selection screening request")
    try:
        _validate_universe_evidence_against_server(req)
    except (RuntimeError, ValueError):
        raise HTTPException(status_code=409, detail="Universe membership changed; resolve sources again")

    if not req.tickers:
        raise HTTPException(status_code=422, detail="At least one ticker is required")

    provider = await run_in_threadpool(market_plugins.market_provider, req.data_source)
    fund_provider = await run_in_threadpool(market_plugins.fund_provider)
    try:
        from server.features.stock_selection.stock_screening import ScreeningEngine as DefaultScreeningEngine

        screening_cls = ScreeningEngine or DefaultScreeningEngine
        engine = screening_cls(
            runtime.get_data_dir(),
            fii_params=None,
            sma_periods=req.sma_periods,
            data_source=req.data_source,
            provider=provider,
            fund_provider=fund_provider,
        )
        fii_params = await worker_tasks._await_cooperative_worker(
            request,
            _prepare_stock_screening,
            StockSelectionAbandoned,
            "screening-preflight",
            engine,
            req,
        )
        if await request.is_disconnected():
            raise asyncio.CancelledError
    except StockSelectionAbandoned:
        raise asyncio.CancelledError
    except Exception as exc:
        _stock_internal_error("Screening market data", exc)
    provenance = _stock_request_provenance(req, "screen_stream")
    compact_provenance = {
        "schema_version": provenance["schema_version"],
        "operation": provenance["operation"],
        "request_id": provenance["request_id"],
        "request_sha256": provenance["request_sha256"],
    }

    async def generate():
        started = False
        cancelled = threading.Event()
        stream = None
        try:
            from server.features.stock_selection.stock_screening import (
                _screening_cache_identity,
                validate_fii_market_params_dict,
                validate_quality_result_dict,
            )

            if fii_params is not None:
                validate_fii_market_params_dict(fii_params.to_dict())

            yield (
                _json.dumps(
                    {
                        "type": "started",
                        "fii_market_data": fii_params.to_dict() if fii_params is not None else None,
                        **provenance,
                    },
                    allow_nan=False,
                )
                + "\n"
            )
            started = True

            cache_hits = 0
            total = len(req.tickers)
            result_count = 0
            saw_fii = False

            stream = engine.run_streaming(
                req.tickers,
                force_refresh=req.force_refresh,
                cancel_check=lambda: _stock_selection_cancel_check(cancelled),
            )
            while True:
                item = await worker_tasks._await_cancellable_worker(
                    _next_stock_screening_item,
                    StockSelectionAbandoned,
                    "screening-stream",
                    cancelled,
                    stream,
                )
                if item is _STOCK_STREAM_DONE:
                    break
                i, ticker, result_dict, cached, reported_total = item
                if (
                    i != result_count
                    or reported_total != total
                    or ticker != req.tickers[result_count]
                    or not isinstance(result_dict, dict)
                    or result_dict.get("ticker") != ticker
                ):
                    raise RuntimeError("Screening stream result cohort does not match the validated request")
                expected_provider = "yfinance" if result_dict.get("type") == "fii" else req.data_source
                if result_dict.get("type") == "fii" and fii_params is None:
                    raise RuntimeError("Screening stream omitted the requested FII market identity")
                saw_fii = saw_fii or result_dict.get("type") == "fii"
                expected_identity = _screening_cache_identity(
                    ticker,
                    expected_provider,
                    sma_periods=req.sma_periods,
                    fii_params=fii_params if result_dict.get("type") == "fii" else None,
                )
                validate_quality_result_dict(result_dict, expected_identity=expected_identity)
                if (
                    not result_dict.get("error")
                    and result_dict.get("data_provenance", {}).get("provider") != expected_provider
                ):
                    raise RuntimeError("Screening stream result provider does not match the validated request")
                if cached:
                    cache_hits += 1

                yield (
                    _json.dumps(
                        {
                            "type": "progress",
                            "ticker": ticker,
                            "current": i + 1,
                            "total": total,
                            "cached": cached,
                            **compact_provenance,
                        },
                        allow_nan=False,
                    )
                    + "\n"
                )

                published_result = _publish_stock_result(result_dict)
                yield (
                    _json.dumps(
                        {
                            "type": "result",
                            "data": published_result,
                            **compact_provenance,
                        },
                        allow_nan=False,
                    )
                    + "\n"
                )
                result_count += 1

            close = getattr(stream, "close", None)
            if close is not None:
                close()
            stream = None

            if result_count != total:
                raise RuntimeError("Screening stream ended before every requested result was produced")
            if (fii_params is not None) != saw_fii:
                raise RuntimeError("Screening stream FII market identity does not match the validated cohort")

            yield (
                _json.dumps(
                    {
                        "type": "done",
                        "meta": {
                            "total": total,
                            "cache_hits": cache_hits,
                            "computed": total - cache_hits,
                        },
                        "elapsed_seconds": round(time.time() - t_start, 2),
                        "fii_market_data": fii_params.to_dict() if fii_params is not None else None,
                        **compact_provenance,
                    },
                    allow_nan=False,
                )
                + "\n"
            )
        except (GeneratorExit, StockSelectionAbandoned):
            return
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            diagnostic_id = uuid.uuid4().hex[:12]
            logger.error(
                "Screening stream failed (diagnostic_id=%s, exception_type=%s)",
                diagnostic_id,
                type(exc).__name__,
            )
            yield (
                _json.dumps(
                    {
                        "type": "failed",
                        "detail": f"Screening stream failed. Diagnostic ID: {diagnostic_id}.",
                        **(compact_provenance if started else provenance),
                    },
                    allow_nan=False,
                )
                + "\n"
            )
        finally:
            cancelled.set()
            if stream is not None:
                close = getattr(stream, "close", None)
                if close is not None:
                    close()

    return StreamingResponse(
        generate(),
        media_type="application/x-ndjson",
        headers={
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
        },
    )
