import logging
import math
import re as _re
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, StrictBool, field_validator
from starlette.concurrency import run_in_threadpool

from server.platform import data_source as data_source_rules
from server.platform import iso_date, runtime, ticker_rules
from server.platform.lazy import _LazyCallable, _LazyModule
from server.platform.market_data import access as market_access
from server.platform.market_data.provider import MarketDataFault, SourceUnavailable
from server.plugins import market as market_plugins

logger = logging.getLogger(__name__)

router = APIRouter()


def _load_engine():
    from server.features.retirement import engine

    return engine


_engine = _LazyModule(_load_engine)
fetch_fx_rate = _LazyCallable(market_access._downloads, "fetch_fx_rate")
load_data = _LazyCallable(_engine, "load_data")


class DownloadRequest(BaseModel):
    tickers: list[str] = Field(default_factory=list, max_length=50)
    start_date: date = date(1990, 1, 1)
    download_inflation: StrictBool = True
    data_source: Literal["yfinance", "sharadar"] = "yfinance"

    @field_validator("tickers")
    @classmethod
    def validate_tickers(cls, values: list[str]) -> list[str]:
        cleaned = ticker_rules._validate_tickers_regex(values, canonicalize=True)
        ticker_rules._reject_duplicate_tickers(cleaned, "tickers")
        return cleaned

    @field_validator("start_date")
    @classmethod
    def validate_start_date(cls, value: date) -> date:
        if value < date(1900, 1, 1) or value > date.today():
            raise ValueError("start_date must be between 1900-01-01 and today")
        return value


@router.post("/api/download")
async def download_data(req: DownloadRequest):
    start_date = req.start_date.isoformat()
    provider = await run_in_threadpool(market_plugins.market_provider, req.data_source)

    results, errors = {}, {}
    for ticker in req.tickers:
        try:
            market_access.download_ticker(
                ticker,
                runtime.get_data_dir(),
                start_date,
                data_source=req.data_source,
                provider=provider,
            )
            results[ticker] = "ok"
        except Exception as e:
            logger.warning("Ticker download failed for %s: %s", ticker, type(e).__name__)
            errors[ticker] = f"{type(e).__name__}: download failed"
    if req.download_inflation:
        try:
            market_access.download_cpi(runtime.get_data_dir(), start_date)
            results["inflation"] = "ok"
        except Exception as e:
            logger.warning("Inflation download failed: %s", type(e).__name__)
            errors["inflation"] = f"{type(e).__name__}: download failed"
    return {"downloaded": results, "errors": errors}


@router.get("/api/data-range")
def data_range(tickers: str, data_source: str = "yfinance"):
    ticker_list = [t.strip().upper() for t in tickers.split(",") if t.strip()]
    if not ticker_list:
        raise HTTPException(status_code=400, detail="No tickers provided")
    try:
        data_source = data_source_rules._validate_data_source_value(data_source)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        ticker_rules._validate_tickers_regex(ticker_list)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    provider = market_plugins.market_provider(data_source)
    try:
        for t in ticker_list:
            market_access.download_ticker(t, runtime.get_data_dir(), data_source=data_source, provider=provider)
        market_access.download_cpi(runtime.get_data_dir())
        nominal_returns, _ = load_data(runtime.get_data_dir(), ticker_list, data_source)
        return {
            "start_year": int(nominal_returns.index[0].year),
            "end_year": int(nominal_returns.index[-1].year),
            "start_date": str(nominal_returns.index[0].date()),
            "end_date": str(nominal_returns.index[-1].date()),
            "months": len(nominal_returns),
        }
    except MarketDataFault as exc:
        raise HTTPException(status_code=exc.status_code, detail="Market data is unavailable") from exc
    except SourceUnavailable as exc:
        raise HTTPException(status_code=503, detail="Market data is unavailable") from exc
    except Exception as exc:
        logger.warning("Data range failed: %s", type(exc).__name__)
        raise HTTPException(status_code=400, detail="Could not read the data range") from exc


@router.get("/api/margin-rate")
def margin_rate(currency: str = "EUR", broker_spread: float = 0.01):
    from server.platform.market_data.downloads import MarginRateUnavailable, fetch_margin_rate

    currency = currency.upper().strip()
    if currency not in ("EUR", "USD"):
        raise HTTPException(status_code=400, detail="Currency must be EUR or USD")
    if not (0.0 <= broker_spread <= 0.10):
        raise HTTPException(status_code=400, detail="broker_spread must be between 0 and 0.10")
    try:
        return fetch_margin_rate(currency, broker_spread)
    except MarginRateUnavailable as exc:
        logger.warning("Margin rate unavailable: %s", type(exc.__cause__).__name__)
        raise HTTPException(status_code=503, detail={"code": "margin_rate_unavailable"}) from exc


@router.get("/api/fx-rate")
def fx_rate(base: str, target: str, date: str | None = None) -> dict[str, object]:
    normalized_base = base.upper().strip()
    normalized_target = target.upper().strip()
    normalized_date = date.strip() if date else None
    if normalized_date is not None and not iso_date._budget_valid_date(normalized_date):
        return market_access._downloads._fx_unavailable_result()
    if normalized_date is None:
        demo_rate = _synthetic_demo_fx_rate(runtime.get_data_dir(), normalized_base, normalized_target)
        if demo_rate is not None:
            return demo_rate
    rate_info = fetch_fx_rate(normalized_base, normalized_target, as_of=normalized_date)
    if not isinstance(rate_info, dict):
        return market_access._downloads._fx_unavailable_result()
    if rate_info.get("valid") is True:
        rate = rate_info.get("rate")
        if isinstance(rate, bool) or not isinstance(rate, (int, float)) or not math.isfinite(rate) or rate <= 0.0:
            return market_access._downloads._fx_unavailable_result()
        observed_date = rate_info.get("date")
        if observed_date is not None and not iso_date._budget_valid_date(observed_date):
            return market_access._downloads._fx_unavailable_result()
        if normalized_date is not None and (observed_date is None or observed_date > normalized_date):
            return market_access._downloads._fx_unavailable_result()
    return rate_info


def _synthetic_demo_fx_rate(data_dir: str, base: str, target: str) -> dict[str, object] | None:
    root = Path(data_dir)
    sentinel = root / "DEMO_DATA.md"
    fixture = root / "cache" / "fx" / "latest.json"
    try:
        sentinel_text = sentinel.read_text(encoding="utf-8")
        if '"synthetic": true' not in sentinel_text or "tools/seed_demo_data.py" not in sentinel_text:
            return None
        payload = runtime._read_json_object(fixture, "Synthetic demo FX fixture")
        if payload.get("schema_version") != 1 or payload.get("source") != "synthetic_demo":
            return None
        as_of = payload.get("as_of")
        if not isinstance(as_of, str):
            return None
        date.fromisoformat(as_of)
        rates = payload.get("rates")
        if not isinstance(rates, dict):
            return None
        direct = rates.get(f"{base}/{target}")
        inverse = rates.get(f"{target}/{base}")
        source_rate = direct if direct is not None else inverse
        if isinstance(source_rate, bool) or not isinstance(source_rate, (int, float)):
            return None
        if not math.isfinite(source_rate) or source_rate <= 0:
            return None
        rate = source_rate if direct is not None else 1 / source_rate
        return {"valid": True, "rate": rate, "date": as_of, "source": "synthetic_demo"}
    except (OSError, RuntimeError, TypeError, ValueError):
        return None


@router.get("/api/validate-currency")
def validate_currency(code: str):
    normalized = code.upper().strip()
    if _re.fullmatch(r"[A-Z]{3}", normalized) is None:
        return {"valid": False, "code": normalized, "error_code": "unsupported_currency"}
    result = fetch_fx_rate(normalized, "USD")
    if result.get("valid") is True:
        return {"valid": True, "code": normalized}
    return {"valid": False, "code": normalized, "error_code": "provider_unavailable"}
