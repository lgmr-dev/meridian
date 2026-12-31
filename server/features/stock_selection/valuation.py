from __future__ import annotations

import hashlib
import io
import json
import logging
import math
import os
import re
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import requests
import yfinance as yf

from server.features.stock_selection.financial_periods import (
    FinancialPeriodError,
    aligned_annual_prefix_length,
    annual_periods_are_consecutive,
    chronological_observation_periods,
    complete_finite_alias_row,
    complete_statement_shares_window,
    elapsed_fiscal_years,
    finite_alias_row_with_gaps,
    require_aligned_annual_periods,
    statement_periods,
)
from server.platform.market_data.provider import BUILT_IN_PROVIDER, MarketDataFault, MarketDataProvider, SourceInvalid
from server.stock_selection_contract import (
    SCREENING_ALGORITHM_VERSION,
    StockSelectionAbandoned,
    is_valid_security_name,
    published_finite_value,
    published_positive_ratio,
    published_positive_value,
    published_valuation_cost_of_equity,
    security_name_from_info,
    valid_sharadar_source_observations,
    validated_stock_selection_ticker_identity,
    yfinance_provider_ticker,
)

logger = logging.getLogger(__name__)


class ProviderDataUnavailable(RuntimeError):
    pass


class SourcedFloat(float):
    def __new__(
        cls,
        value: float,
        *,
        source_fetched_at: str,
        sha256: str,
        observation_as_of: str | None = None,
    ):
        instance = super().__new__(cls, value)
        instance.source_fetched_at = source_fetched_at
        instance.sha256 = sha256
        instance.observation_as_of = observation_as_of
        return instance


def _sharadar_row_provenance_valid(result: TickerResult, ticker: str) -> bool:
    try:
        return _valid_valuation_provenance(
            result.data_provenance, ticker, result.type, result.model, result.currency, result.statement_currency
        )
    except (ValueError, OverflowError):
        return False


def _record_safe_row_error(result: TickerResult, context: str, exc: Exception) -> None:
    diagnostic_id = uuid.uuid4().hex[:12]
    for field_name in TickerResult.__dataclass_fields__:
        if field_name not in {"ticker", "name", "type", "model", "warnings", "error", "diagnostic_id"}:
            setattr(result, field_name, None)
    result.signal = "unknown"
    result.error = f"{context} data is unavailable. Diagnostic ID: {diagnostic_id}."
    result.diagnostic_id = diagnostic_id
    logger.error(
        "%s failed for %s (diagnostic_id=%s, exception_type=%s)",
        context,
        result.ticker,
        diagnostic_id,
        type(exc).__name__,
    )


def _sanitize_jsonable(value):
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return value
    if isinstance(value, (np.floating,)):
        v = float(value)
        return None if not math.isfinite(v) else v
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, dict):
        return {k: _sanitize_jsonable(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_sanitize_jsonable(v) for v in value]
    if isinstance(value, tuple):
        return tuple(_sanitize_jsonable(v) for v in value)
    return value


PERPETUAL_GROWTH_RATE = 0.02
PROJECTION_YEARS = 5
REVERSE_DCF_GROWTH_MIN = -0.5
REVERSE_DCF_GROWTH_MAX = 5.0
DEFAULT_BR_GROWTH_RATE = 0.05

SCENARIO_GROWTH_DELTA = 0.25
SCENARIO_COE_DELTA = 0.05
SCENARIO_CAP_DELTA = 0.25

NET_INCOME_KEY = "Net Income"
NET_INCOME_COMMON_KEY = "Net Income Common Stockholders"
DEPRECIATION_KEY = "Depreciation And Amortization"
DEPRECIATION_ALT_KEY = "Depreciation Amortization Depletion"
CAPEX_KEY = "Capital Expenditure"
CHANGE_IN_WC_KEY = "Change In Working Capital"
NET_ST_DEBT_KEY = "Net Short Term Debt Issuance"
NET_LT_DEBT_KEY = "Net Long Term Debt Issuance"
NET_DEBT_ISSUANCE_KEY = "Net Debt Issuance"
NET_DEBT_ISSUANCE_ALT_KEY = "Net Issuance Payments Of Debt"
DIVIDENDS_PAID_KEY = "Cash Dividends Paid"
STOCKHOLDERS_EQUITY_KEY = "Stockholders Equity"
TOTAL_CURRENT_ASSETS_KEY = "Current Assets"
TOTAL_CURRENT_LIABILITIES_KEY = "Current Liabilities"

OPERATING_INCOME_KEY = "Operating Income"
EBIT_KEY = "EBIT"
TAX_PROVISION_KEY = "Tax Provision"
PRETAX_INCOME_KEY = "Pretax Income"
TOTAL_DEBT_KEY = "Total Debt"
CASH_KEY = "Cash Cash Equivalents And Short Term Investments"
CASH_ALT_KEY = "Cash And Cash Equivalents"

GOODWILL_KEY = "Goodwill"
INTANGIBLE_ASSETS_KEY = "Intangible Assets"

ERP_URL = "https://pages.stern.nyu.edu/~adamodar/pc/implprem/ERPbymonth.xlsx"
CTRY_PREM_URL = "https://pages.stern.nyu.edu/~adamodar/pc/datasets/ctryprem.xlsx"

BCB_SELIC_URL = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados?formato=json"
BCB_SELIC_WINDOW = timedelta(days=10)

FINANCIAL_SECTORS = {
    "financial services",
    "financial",
    "banks",
    "insurance",
    "diversified financials",
    "banks—diversified",
    "banks—regional",
    "insurance—diversified",
    "insurance—life",
    "insurance—property & casualty",
    "insurance—reinsurance",
    "insurance—specialty",
    "capital markets",
    "credit services",
}

REIT_INDUSTRIES = {
    "reit",
    "real estate investment trust",
    "reit—diversified",
    "reit—industrial",
    "reit—office",
    "reit—residential",
    "reit—retail",
    "reit—specialty",
    "reit—healthcare facilities",
    "reit—hotel & motel",
    "reit—mortgage",
}

PROVIDER_ASSET_IDENTITY_SCHEMA_VERSION = 1

UNDERVALUED_THRESHOLD = 0.85
OVERVALUED_THRESHOLD = 1.15

HEADERS = {"User-Agent": "Mozilla/5.0 (Meridian Valuation Engine)"}


@dataclass
class ValuationConfig:
    tickers: list[str]
    perpetual_growth_rate: float = PERPETUAL_GROWTH_RATE
    projection_years: int = PROJECTION_YEARS
    br_growth_rate: float = DEFAULT_BR_GROWTH_RATE
    undervalued_threshold: float = UNDERVALUED_THRESHOLD
    overvalued_threshold: float = OVERVALUED_THRESHOLD
    model_overrides: dict[str, str] = field(default_factory=dict)
    scenarios_enabled: bool = True


@dataclass
class MarketData:
    us_risk_free_rate: float = 0.0
    us_erp: float = 0.0
    br_country_risk: float = 0.0
    br_risk_free_rate: float | None = None
    fetched_at: str = ""
    provenance: dict = field(default_factory=dict)


@dataclass
class TickerResult:
    ticker: str = ""
    name: str = ""
    type: str = "stock"
    currency: str | None = None
    statement_currency: str | None = None
    price: float | None = None
    fair_value: float | None = None
    price_to_fair_value: float | None = None
    signal: str = "n/a"
    cost_of_equity: float | None = None
    beta: float | None = None
    dividend_yield: float | None = None
    pe_ratio: float | None = None
    peg_ratio: float | None = None
    implied_growth: float | None = None
    implied_coe: float | None = None
    implied_cap_years: float | None = None
    fcfe_growth: float | None = None
    earnings_growth: float | None = None
    roe: float | None = None
    roic: float | None = None
    fcfe: float | None = None
    fcfe_shares: float | None = None
    net_income: float | None = None
    fair_value_bear: float | None = None
    fair_value_bull: float | None = None
    pfv_bear: float | None = None
    pfv_bull: float | None = None
    pe_history: dict | None = None
    price_to_book: float | None = None
    annual_dividend: float | None = None
    dividend_growth: float | None = None
    book_value_per_share: float | None = None
    tangible_book_per_share: float | None = None
    price_to_tangible_book: float | None = None
    excess_return_spread: float | None = None
    normalized_roe: float | None = None
    retention_ratio: float | None = None
    ffo_per_share: float | None = None
    p_ffo: float | None = None
    earnings_plus_da_per_share: float | None = None
    p_earnings_plus_da: float | None = None
    model: str = ""
    data_provenance: dict | None = None
    warnings: list[str] = field(default_factory=list)
    error: str | None = None
    diagnostic_id: str | None = None

    def to_dict(self) -> dict:
        return _sanitize_jsonable({k: v for k, v in self.__dict__.items()})


def _published_fair_value_identity(price: object, fair_value: object) -> tuple[float | None, float | None]:
    published_fair_value = published_positive_value(fair_value, 2)
    if published_fair_value is None:
        return None, None
    published_ratio = published_positive_ratio(price, published_fair_value, 3)
    if published_ratio is None:
        return None, None
    return published_fair_value, published_ratio


def _publish_base_valuation(result: TickerResult, fair_value: float, cfg: ValuationConfig) -> bool:
    published_fair_value, published_ratio = _published_fair_value_identity(result.price, fair_value)
    result.fair_value = published_fair_value
    result.price_to_fair_value = published_ratio
    if published_ratio is None:
        result.signal = "n/a"
        return False
    if published_ratio < cfg.undervalued_threshold:
        result.signal = "undervalued"
    elif published_ratio > cfg.overvalued_threshold:
        result.signal = "overvalued"
    else:
        result.signal = "fair"
    return True


_VALUATION_NUMERIC_FIELDS = {
    "price",
    "fair_value",
    "price_to_fair_value",
    "cost_of_equity",
    "beta",
    "dividend_yield",
    "pe_ratio",
    "peg_ratio",
    "implied_growth",
    "implied_coe",
    "implied_cap_years",
    "fcfe_growth",
    "earnings_growth",
    "roe",
    "roic",
    "fcfe",
    "fcfe_shares",
    "net_income",
    "fair_value_bear",
    "fair_value_bull",
    "pfv_bear",
    "pfv_bull",
    "price_to_book",
    "annual_dividend",
    "dividend_growth",
    "book_value_per_share",
    "tangible_book_per_share",
    "price_to_tangible_book",
    "excess_return_spread",
    "normalized_roe",
    "retention_ratio",
    "ffo_per_share",
    "p_ffo",
    "earnings_plus_da_per_share",
    "p_earnings_plus_da",
}


def _parse_provenance_timestamp(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(UTC)


def _valid_provenance_sha(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) is not None


def _valid_safe_valuation_diagnostic(error: object, diagnostic_id: object) -> bool:
    if not isinstance(diagnostic_id, str) or re.fullmatch(r"[a-f0-9]{12}", diagnostic_id) is None:
        return False
    return (
        isinstance(error, str)
        and re.fullmatch(
            rf"[A-Za-z ]+ data is unavailable\. Diagnostic ID: {diagnostic_id}\.",
            error,
        )
        is not None
    )


def _valid_valuation_provenance(
    value: object,
    ticker: str,
    asset_type: str,
    model: str,
    price_currency: str,
    statement_currency: str | None,
) -> bool:
    if not isinstance(value, dict) or value.get("provider") not in {"yfinance", "sharadar"}:
        return False
    observations = value.get("observations")
    if value.get("ticker") != ticker or not isinstance(observations, dict) or not observations:
        return False
    if value.get("denominations") != {
        "price_currency": price_currency,
        "statement_currency": statement_currency,
    }:
        return False
    if not valid_provider_asset_identity(value.get("asset_identity"), ticker, asset_type):
        return False
    required_temporal = {
        "fcfe": {"financials", "balance_sheet", "cashflow"},
        "excess_return": {"financials", "balance_sheet", "cashflow"},
        "ddm": {"dividends"},
    }.get(model, set())
    if any(
        key not in observations
        or not isinstance(observations[key], dict)
        or observations[key].get("status") == "unavailable"
        for key in required_temporal
    ):
        return False
    if not any(
        _is_current_price_observation(key) and entry.get("status") != "unavailable"
        for key, entry in observations.items()
        if isinstance(entry, dict)
    ):
        return False
    future_limit = datetime.now(UTC)
    temporal_keys = {"financials", "balance_sheet", "cashflow", "dividends", "history"}
    for key, entry in observations.items():
        current_price_observation = _is_current_price_observation(key)
        requires_as_of = key in temporal_keys or key.startswith("history:")
        unavailable = isinstance(entry, dict) and entry.get("status") == "unavailable"
        optional_unavailable = (
            unavailable and requires_as_of and key not in required_temporal and not current_price_observation
        )
        if (
            not isinstance(entry, dict)
            or entry.get("source") != value["provider"]
            or entry.get("status", "observed") not in {"observed", "unavailable"}
            or not _valid_provenance_sha(entry.get("sha256"))
            or (timestamp := _parse_provenance_timestamp(entry.get("retrieved_at"))) is None
            or timestamp > future_limit
            or (unavailable and not optional_unavailable)
            or (
                optional_unavailable
                and (entry.get("as_of") is not None or not (entry.get("rows") == 0 or entry.get("columns") == 0))
            )
            or (
                requires_as_of
                and not optional_unavailable
                and (
                    (as_of := _parse_provenance_timestamp(entry.get("as_of"))) is None
                    or as_of > future_limit
                    or (current_price_observation and datetime.now(UTC) - as_of > timedelta(days=7))
                )
            )
        ):
            return False
    if value["provider"] == "sharadar":
        requires_model_inputs = model in {"fcfe", "ddm", "excess_return"}
        if not valid_sharadar_source_observations(
            value.get("source_observations"),
            schema_version=value.get("source_observation_schema_version"),
            observations=observations,
            ticker=ticker,
            asset_type=asset_type,
            requires_sf1=requires_model_inputs,
            requires_beta=requires_model_inputs,
        ):
            return False
    return True


def _is_current_price_observation(key: str) -> bool:
    if key == "history":
        return True
    if not key.startswith("history:"):
        return False
    try:
        query = json.loads(key.removeprefix("history:"))
    except (TypeError, ValueError):
        return False
    return isinstance(query, dict) and str(query.get("period")) == "5d"


def _valid_model_inputs(data: dict) -> bool:
    required_fields = {
        "fcfe": ("beta", "cost_of_equity", "fcfe", "fcfe_growth", "fcfe_shares", "net_income"),
        "ddm": ("beta", "cost_of_equity", "annual_dividend"),
        "excess_return": (
            "beta",
            "cost_of_equity",
            "book_value_per_share",
            "normalized_roe",
            "retention_ratio",
            "roe",
            "excess_return_spread",
        ),
        "none": (),
    }
    fields_for_model = required_fields.get(data.get("model"))
    if fields_for_model is None or any(not isinstance(data.get(field), (int, float)) for field in fields_for_model):
        return False
    return (data.get("model") != "ddm" or data["annual_dividend"] > 0) and (
        data.get("model") != "excess_return"
        or (
            data["book_value_per_share"] > 0
            and 0 <= data["retention_ratio"] <= 1
            and data["excess_return_spread"]
            == published_finite_value(data["normalized_roe"] - data["cost_of_equity"], 4)
        )
    )


def _expected_excess_return_fair_value(data: dict, projection_years: int) -> tuple[bool, float | None]:
    if data.get("model") != "excess_return":
        return True, None
    if not isinstance(projection_years, int) or isinstance(projection_years, bool) or not 1 <= projection_years <= 50:
        return False, None
    book_value = data.get("book_value_per_share")
    normalized_roe = data.get("normalized_roe")
    stable_roe = data.get("cost_of_equity")
    retention = data.get("retention_ratio")
    if not all(
        isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        for value in (book_value, normalized_roe, stable_roe, retention)
    ):
        return False, None
    if book_value <= 0 or not 0 <= retention <= 1 or 1 + stable_roe <= 0:
        return False, None
    projected_book = float(book_value)
    pv_excess = 0.0
    for year in range(1, projection_years + 1):
        fade = (year - 1) / max(projection_years - 1, 1)
        roe = normalized_roe * (1 - fade) + stable_roe * fade
        growth_factor = 1 + roe * retention
        discount_factor = (1 + stable_roe) ** year
        excess_return = (roe - stable_roe) * projected_book
        pv_excess += excess_return / discount_factor
        projected_book *= growth_factor
        if (
            not math.isfinite(growth_factor)
            or growth_factor <= 0
            or not math.isfinite(discount_factor)
            or discount_factor <= 0
            or not math.isfinite(pv_excess)
            or not math.isfinite(projected_book)
            or projected_book <= 0
        ):
            return False, None
    total_value = book_value + pv_excess
    if not math.isfinite(total_value) or total_value <= 0:
        return True, None
    return True, published_positive_value(total_value, 2)


def _expected_intrinsic_fair_values(
    data: dict,
    *,
    projection_years: int,
    perpetual_growth_rate: float,
    br_growth_rate: float,
    scenarios_enabled: bool,
) -> tuple[bool, float | None, float | None, float | None]:
    model = data.get("model")
    if model == "excess_return":
        valid, fair_value = _expected_excess_return_fair_value(data, projection_years)
        if fair_value is not None:
            fair_value = _published_fair_value_identity(data.get("price"), fair_value)[0]
        return valid, fair_value, None, None
    if model == "fcfe":
        fcfe = data.get("fcfe")
        shares = data.get("fcfe_shares")
        growth = data.get("fcfe_growth")
        coe = data.get("cost_of_equity")
        if (
            not all(
                isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
                for value in (fcfe, shares, growth, coe)
            )
            or shares <= 0
        ):
            return False, None, None, None
        present_value = project_and_discount_fcfe(
            fcfe,
            growth,
            coe,
            perpetual_growth_rate,
            projection_years,
        )
        fair_value = (
            _published_fair_value_identity(data.get("price"), present_value / shares)[0]
            if present_value is not None
            else None
        )
        if fair_value is None or not scenarios_enabled:
            return True, fair_value, None, None
        bear_value, bull_value = dcf_two_stage_scenarios(
            fcfe,
            growth,
            coe,
            perpetual_growth_rate,
            projection_years,
        )
        return (
            True,
            fair_value,
            _published_fair_value_identity(data.get("price"), bear_value / shares)[0]
            if bear_value is not None
            else None,
            _published_fair_value_identity(data.get("price"), bull_value / shares)[0]
            if bull_value is not None
            else None,
        )
    if model == "ddm":
        annual_dividend = data.get("annual_dividend")
        dividend_growth = data.get("dividend_growth")
        coe = data.get("cost_of_equity")
        if not all(
            isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
            for value in (annual_dividend, coe)
        ) or (
            dividend_growth is not None
            and (
                isinstance(dividend_growth, bool)
                or not isinstance(dividend_growth, (int, float))
                or not math.isfinite(dividend_growth)
                or dividend_growth <= -1
            )
        ):
            return False, None, None, None
        long_growth = br_growth_rate if data["ticker"].endswith(".SA") else perpetual_growth_rate
        present_value, _ = _ddm_h_model(
            annual_dividend,
            coe,
            long_growth,
            dividend_growth,
            projection_years,
        )
        fair_value = _published_fair_value_identity(data.get("price"), present_value)[0]
        if fair_value is None or not scenarios_enabled:
            return True, fair_value, None, None
        bear_value, bull_value = ddm_h_model_scenarios(
            annual_dividend,
            coe,
            long_growth,
            dividend_growth,
            projection_years,
        )
        return (
            True,
            fair_value,
            _published_fair_value_identity(data.get("price"), bear_value)[0],
            _published_fair_value_identity(data.get("price"), bull_value)[0],
        )
    return True, None, None, None


def validate_valuation_result_dict(
    data: object,
    *,
    undervalued_threshold: float = UNDERVALUED_THRESHOLD,
    overvalued_threshold: float = OVERVALUED_THRESHOLD,
    expected_model: str | None = None,
    scenarios_enabled: bool = True,
    projection_years: int = PROJECTION_YEARS,
    perpetual_growth_rate: float = PERPETUAL_GROWTH_RATE,
    br_growth_rate: float = DEFAULT_BR_GROWTH_RATE,
) -> None:
    if not (
        math.isfinite(undervalued_threshold)
        and math.isfinite(overvalued_threshold)
        and 0 < undervalued_threshold < overvalued_threshold < 2
        and isinstance(projection_years, int)
        and not isinstance(projection_years, bool)
        and 1 <= projection_years <= 50
        and isinstance(perpetual_growth_rate, (int, float))
        and not isinstance(perpetual_growth_rate, bool)
        and math.isfinite(perpetual_growth_rate)
        and -0.05 <= perpetual_growth_rate <= 0.10
        and isinstance(br_growth_rate, (int, float))
        and not isinstance(br_growth_rate, bool)
        and math.isfinite(br_growth_rate)
        and -0.05 <= br_growth_rate <= 0.20
    ):
        raise ValueError("Valuation request parameters are invalid")
    if not isinstance(data, dict) or set(data) != set(TickerResult.__dataclass_fields__):
        raise ValueError("Valuation engine returned a malformed result row")
    ticker = data.get("ticker")
    if not isinstance(ticker, str) or normalize_ticker(ticker) != ticker:
        raise ValueError("Valuation engine returned a malformed result row")
    expected_models = {
        "stock": "fcfe",
        "financial": "excess_return",
        "reit": "ddm",
        "fii": "ddm",
        "etf": "none",
        "unknown": "unavailable",
    }
    if data.get("type") not in expected_models:
        raise ValueError("Valuation engine returned a malformed result row")
    resolved_expected_model = (
        "none"
        if data["type"] == "etf"
        else expected_models[data["type"]]
        if expected_model in {None, "auto"}
        else expected_model
    )
    if resolved_expected_model not in {"fcfe", "ddm", "excess_return", "none", "unavailable"}:
        raise ValueError("Valuation result expected model is invalid")
    if not isinstance(data.get("warnings"), list) or not all(isinstance(item, str) for item in data["warnings"]):
        raise ValueError("Valuation engine returned a malformed result row")
    if not is_valid_security_name(data.get("name"), allow_empty=True):
        raise ValueError("Valuation engine returned a malformed result row")
    if any(
        value is not None
        and (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value))
        for key, value in data.items()
        if key in _VALUATION_NUMERIC_FIELDS
    ):
        raise ValueError("Valuation engine returned a malformed result row")
    if data.get("error") is not None:
        error_only_fields = {
            "ticker",
            "name",
            "type",
            "model",
            "signal",
            "warnings",
            "error",
            "diagnostic_id",
        }
        if (
            not _valid_safe_valuation_diagnostic(data["error"], data.get("diagnostic_id"))
            or data.get("signal") != "unknown"
            or any(value is not None for key, value in data.items() if key not in error_only_fields)
        ):
            raise ValueError("Valuation engine returned an unsafe error row")
        return
    projection_valid, expected_fair_value, expected_bear_value, expected_bull_value = _expected_intrinsic_fair_values(
        data,
        projection_years=projection_years,
        perpetual_growth_rate=perpetual_growth_rate,
        br_growth_rate=br_growth_rate,
        scenarios_enabled=scenarios_enabled,
    )
    if (
        data.get("model") != resolved_expected_model
        or data.get("signal") not in {"undervalued", "fair", "overvalued", "n/a"}
        or not isinstance(data.get("price"), (int, float))
        or data["price"] <= 0
        or not isinstance(data.get("currency"), str)
        or re.fullmatch(r"[A-Z]{3}", data["currency"]) is None
        or (
            data.get("statement_currency") is not None
            and (
                not isinstance(data["statement_currency"], str)
                or re.fullmatch(r"[A-Z]{3}", data["statement_currency"]) is None
            )
        )
        or data.get("diagnostic_id") is not None
        or not _valid_model_inputs(data)
        or not projection_valid
        or not _valid_valuation_provenance(
            data.get("data_provenance"),
            ticker,
            data["type"],
            data["model"],
            data["currency"],
            data.get("statement_currency"),
        )
    ):
        raise ValueError("Valuation engine returned a malformed success row")
    if data["model"] in {"fcfe", "excess_return"} and data.get("statement_currency") != data["currency"]:
        raise ValueError("Valuation engine returned cross-currency statement model inputs")
    if data["type"] == "etf" and data.get("statement_currency") is not None:
        raise ValueError("Valuation engine returned statement denomination evidence for an ETF")
    if (
        data["model"] == "ddm"
        and data.get("statement_currency") != data["currency"]
        and any(
            data.get(field) is not None
            for field in (
                "price_to_book",
                "tangible_book_per_share",
                "price_to_tangible_book",
                "ffo_per_share",
                "p_ffo",
                "earnings_plus_da_per_share",
                "p_earnings_plus_da",
            )
        )
    ):
        raise ValueError("Valuation engine returned cross-currency statement diagnostics")
    if data["type"] == "etf" and (
        data.get("signal") != "n/a"
        or any(
            data.get(field) is not None
            for field in (
                "fair_value",
                "price_to_fair_value",
                "fair_value_bear",
                "fair_value_bull",
                "pfv_bear",
                "pfv_bull",
                "beta",
                "cost_of_equity",
                "fcfe",
                "fcfe_growth",
                "fcfe_shares",
                "net_income",
                "annual_dividend",
                "dividend_growth",
                "book_value_per_share",
                "normalized_roe",
                "retention_ratio",
                "roe",
                "excess_return_spread",
            )
        )
    ):
        raise ValueError("Valuation engine returned intrinsic-model evidence for an ETF")
    fair_value = data.get("fair_value")
    ratio = data.get("price_to_fair_value")
    if data["model"] in {"fcfe", "ddm", "excess_return"} and fair_value != expected_fair_value:
        raise ValueError(f"Valuation engine returned a {data['model']} value inconsistent with published inputs")
    if fair_value is None:
        if ratio is not None or data["signal"] != "n/a":
            raise ValueError("Valuation engine returned inconsistent unavailable valuation data")
    else:
        if (
            fair_value <= 0
            or not isinstance(ratio, (int, float))
            or ratio != published_positive_ratio(data["price"], fair_value, 3)
        ):
            raise ValueError("Valuation engine returned inconsistent fair-value data")
        expected_signal = (
            "undervalued" if ratio < undervalued_threshold else "overvalued" if ratio > overvalued_threshold else "fair"
        )
        if data["signal"] != expected_signal:
            raise ValueError("Valuation engine returned a signal inconsistent with price-to-fair-value")
    scenario_values = {
        "bear": (data.get("fair_value_bear"), data.get("pfv_bear")),
        "bull": (data.get("fair_value_bull"), data.get("pfv_bull")),
    }
    expected_scenario_values = {"bear": expected_bear_value, "bull": expected_bull_value}
    if not isinstance(scenarios_enabled, bool):
        raise ValueError("Valuation scenario setting is invalid")
    if not scenarios_enabled and any(value is not None for pair in scenario_values.values() for value in pair):
        raise ValueError("Valuation engine returned scenarios for a disabled request")
    for label, (scenario_fair_value, scenario_ratio) in scenario_values.items():
        if (scenario_fair_value is None) != (scenario_ratio is None):
            raise ValueError(f"Valuation engine returned an incomplete {label} scenario")
        if scenario_fair_value is None:
            if expected_scenario_values[label] is not None:
                raise ValueError(f"Valuation engine omitted the expected {label} scenario")
            continue
        if (
            fair_value is None
            or scenario_fair_value <= 0
            or scenario_ratio <= 0
            or scenario_fair_value != expected_scenario_values[label]
            or scenario_ratio != published_positive_ratio(data["price"], scenario_fair_value, 3)
            or (label == "bear" and scenario_fair_value > fair_value)
            or (label == "bull" and scenario_fair_value < fair_value)
        ):
            raise ValueError(f"Valuation engine returned an inconsistent {label} scenario")
    bear_fair_value = scenario_values["bear"][0]
    bull_fair_value = scenario_values["bull"][0]
    if bear_fair_value is not None and bull_fair_value is not None and bear_fair_value > bull_fair_value:
        raise ValueError("Valuation engine returned an inverted scenario range")
    history = data.get("pe_history")
    if history is not None:
        expected_history_fields = {"values", "p25", "median", "p75", "current", "current_percentile"}
        if not isinstance(history, dict) or set(history) != expected_history_fields or data["type"] != "stock":
            raise ValueError("Valuation engine returned malformed P/E history")
        values = history["values"]
        if (
            not isinstance(values, list)
            or len(values) < 3
            or not all(
                isinstance(value, (int, float))
                and not isinstance(value, bool)
                and math.isfinite(value)
                and _PE_BOUNDS[0] < value <= _PE_BOUNDS[1]
                for value in values
            )
        ):
            raise ValueError("Valuation engine returned malformed P/E history")
        expected_quantiles = {
            "p25": published_finite_value(float(np.percentile(values, 25)), 2),
            "median": published_finite_value(float(np.median(values)), 2),
            "p75": published_finite_value(float(np.percentile(values, 75)), 2),
        }
        if any(
            not isinstance(history[field], (int, float))
            or isinstance(history[field], bool)
            or not math.isfinite(history[field])
            or history[field] != expected
            for field, expected in expected_quantiles.items()
        ):
            raise ValueError("Valuation engine returned malformed P/E history")
        current = history["current"]
        current_percentile = history["current_percentile"]
        if (current is None) != (current_percentile is None):
            raise ValueError("Valuation engine returned malformed P/E history")
        if current is not None:
            expected_percentile = published_finite_value(
                (sum(value < current for value in values) + 0.5 * sum(value == current for value in values))
                / len(values),
                2,
            )
            if (
                not isinstance(current, (int, float))
                or isinstance(current, bool)
                or not _PE_BOUNDS[0] < current <= _PE_BOUNDS[1]
                or data.get("pe_ratio") is None
                or current != data["pe_ratio"]
                or not isinstance(current_percentile, (int, float))
                or isinstance(current_percentile, bool)
                or not 0 <= current_percentile <= 1
                or current_percentile != expected_percentile
            ):
                raise ValueError("Valuation engine returned malformed P/E history")


def _valuation_source_timestamps(results: list[dict], market_payload: dict) -> list[datetime]:
    candidates: list[datetime] = []
    for row in results:
        if row.get("error"):
            continue
        provenance = row.get("data_provenance") or {}
        if provenance.get("provider") == "sharadar":
            entries = provenance.get("source_observations") or []
            timestamps = [
                _parse_provenance_timestamp(entry.get("source_fetched_at"))
                for entry in entries
                if isinstance(entry, dict)
            ]
        else:
            entries = (provenance.get("observations") or {}).values()
            timestamps = [
                _parse_provenance_timestamp(entry.get("retrieved_at")) for entry in entries if isinstance(entry, dict)
            ]
        candidates.extend(timestamp for timestamp in timestamps if timestamp is not None)
    if market_payload.get("status") == "observed":
        timestamp = _parse_provenance_timestamp(market_payload.get("fetched_at"))
        if timestamp is not None:
            candidates.append(timestamp)
    return candidates


def _valid_market_observation(entry: object) -> bool:
    if not isinstance(entry, dict) or entry.get("status") != "observed":
        return False
    retrieved_at = _parse_provenance_timestamp(entry.get("retrieved_at"))
    source_fetched_at = _parse_provenance_timestamp(entry.get("source_fetched_at"))
    now = datetime.now(UTC)
    return (
        isinstance(entry.get("source"), str)
        and bool(entry["source"])
        and _valid_provenance_sha(entry.get("sha256"))
        and retrieved_at is not None
        and source_fetched_at is not None
        and retrieved_at <= now
        and source_fetched_at <= now
        and source_fetched_at <= retrieved_at
    )


def _validate_valuation_market_data(market: object, results: list[dict]) -> None:
    if not isinstance(market, dict):
        raise ValueError("Valuation engine returned malformed market data")
    status = market.get("status")
    non_market_rows = all(row.get("error") or row.get("type") == "etf" for row in results)
    if status == "not_required":
        if (
            set(market) != {"status", "fetched_at", "provenance"}
            or not non_market_rows
            or market.get("fetched_at") is not None
            or market.get("provenance") != {}
        ):
            raise ValueError("Valuation engine returned malformed market data")
        return
    if status == "unavailable":
        if (
            set(market) != {"status", "diagnostic_id", "fetched_at", "provenance"}
            or not non_market_rows
            or not isinstance(market.get("diagnostic_id"), str)
            or re.fullmatch(r"[a-f0-9]{12}", market["diagnostic_id"]) is None
            or market.get("fetched_at") is not None
            or market.get("provenance") != {}
        ):
            raise ValueError("Valuation engine returned malformed market data")
        return
    expected_keys = {
        "status",
        "us_risk_free_rate",
        "us_erp",
        "br_country_risk",
        "br_risk_free_rate",
        "fetched_at",
        "provenance",
    }
    provenance = market.get("provenance")
    needs_brazil = any(
        row.get("ticker", "").endswith(".SA") and row.get("type") not in {"etf", "unknown"} for row in results
    )
    required_entries = ("us_risk_free_rate", "us_erp")
    if (
        status != "observed"
        or set(market) != expected_keys
        or not all(
            isinstance(market.get(field), (int, float))
            and not isinstance(market[field], bool)
            and math.isfinite(market[field])
            and market[field] > 0
            for field in required_entries
        )
        or not isinstance(market.get("br_country_risk"), (int, float))
        or isinstance(market["br_country_risk"], bool)
        or not math.isfinite(market["br_country_risk"])
        or market["br_country_risk"] < 0
        or not isinstance(provenance, dict)
        or set(provenance) != {"us_risk_free_rate", "us_erp", "br_country_risk", "br_risk_free_rate"}
        or not all(_valid_market_observation(provenance.get(field)) for field in required_entries)
    ):
        raise ValueError("Valuation engine returned malformed market data")

    country_risk = provenance["br_country_risk"]
    if needs_brazil:
        if market["br_country_risk"] <= 0 or not _valid_market_observation(country_risk):
            raise ValueError("Valuation engine returned malformed market data")
    elif not (
        market["br_country_risk"] == 0
        and isinstance(country_risk, dict)
        and country_risk.get("status") == "not_required"
        and all(country_risk.get(field) is None for field in ("source", "retrieved_at", "source_fetched_at", "sha256"))
    ):
        raise ValueError("Valuation engine returned malformed market data")

    br_risk_free_rate = market.get("br_risk_free_rate")
    br_risk_free_evidence = provenance["br_risk_free_rate"]
    if isinstance(br_risk_free_evidence, dict) and br_risk_free_evidence.get("status") == "observed":
        if (
            not isinstance(br_risk_free_rate, (int, float))
            or isinstance(br_risk_free_rate, bool)
            or not math.isfinite(br_risk_free_rate)
            or br_risk_free_rate < 0
            or not _valid_market_observation(br_risk_free_evidence)
        ):
            raise ValueError("Valuation engine returned malformed market data")
    elif needs_brazil:
        if not (
            br_risk_free_rate is None
            and isinstance(br_risk_free_evidence, dict)
            and set(br_risk_free_evidence)
            == {"status", "source", "retrieved_at", "source_fetched_at", "sha256", "reason"}
            and br_risk_free_evidence.get("status") == "unavailable"
            and isinstance(br_risk_free_evidence.get("source"), str)
            and bool(br_risk_free_evidence["source"])
            and (_parse_provenance_timestamp(br_risk_free_evidence.get("retrieved_at"))) is not None
            and br_risk_free_evidence.get("source_fetched_at") is None
            and br_risk_free_evidence.get("sha256") is None
            and br_risk_free_evidence.get("reason") == "provider_unavailable"
        ):
            raise ValueError("Valuation engine returned malformed market data")
    elif not (
        br_risk_free_rate is None
        and isinstance(br_risk_free_evidence, dict)
        and br_risk_free_evidence.get("status") == "not_required"
        and all(
            br_risk_free_evidence.get(field) is None
            for field in ("source", "retrieved_at", "source_fetched_at", "sha256")
        )
    ):
        raise ValueError("Valuation engine returned malformed market data")

    required_source_times = [
        _parse_provenance_timestamp(provenance[field].get("source_fetched_at")) for field in required_entries
    ]
    if needs_brazil:
        required_source_times.append(_parse_provenance_timestamp(country_risk.get("source_fetched_at")))
    fetched_at = _parse_provenance_timestamp(market.get("fetched_at"))
    if (
        fetched_at is None
        or any(timestamp is None for timestamp in required_source_times)
        or fetched_at != min(required_source_times)
    ):
        raise ValueError("Valuation engine returned malformed market data")


def validate_valuation_result_envelope(value: object) -> None:
    if not isinstance(value, dict) or not isinstance(value.get("results"), list):
        raise ValueError("Valuation engine returned a malformed result envelope")
    market = value.get("market_data")
    _validate_valuation_market_data(market, value["results"])
    if market["status"] == "observed":
        for row in value["results"]:
            if row.get("error") is not None or row.get("model") not in {"fcfe", "ddm", "excess_return"}:
                continue
            expected_cost_of_equity = published_valuation_cost_of_equity(
                row.get("beta"),
                row.get("ticker"),
                market.get("us_risk_free_rate"),
                market.get("us_erp"),
                market.get("br_country_risk"),
            )
            if expected_cost_of_equity is None or row.get("cost_of_equity") != expected_cost_of_equity:
                raise ValueError("Valuation engine returned a discount rate inconsistent with market evidence")
    source_fetched_at = _parse_provenance_timestamp(value.get("source_fetched_at"))
    if source_fetched_at is None or source_fetched_at > datetime.now(UTC):
        raise ValueError("Valuation engine returned an invalid cohort source timestamp")
    candidates = _valuation_source_timestamps(value["results"], value["market_data"])
    if candidates and source_fetched_at != min(candidates):
        raise ValueError("Valuation engine returned a cohort source timestamp inconsistent with its evidence")
    if value.get("algorithm_version") != SCREENING_ALGORITHM_VERSION:
        raise ValueError("Valuation engine returned a result without the current Stock Selection algorithm version")


def _oldest_result_source_timestamp(results: list[dict], market_payload: dict) -> str:
    candidates = _valuation_source_timestamps(results, market_payload)
    if not candidates:
        candidates.append(datetime.now(UTC))
    return min(candidates).isoformat()


def detect_asset_type(ticker: str, info: dict | None = None) -> str:
    identity = provider_asset_identity(info or {})
    quote_type = identity["quote_type"]
    sector = identity["sector"]
    industry = identity["industry"]
    if quote_type == "ETF":
        return "etf"

    if is_brazilian_fii_candidate(ticker):
        if quote_type == "EQUITY" and any(marker in industry for marker in REIT_INDUSTRIES):
            return "fii"
        return "unknown"

    if sector or industry:
        if any(r in industry for r in REIT_INDUSTRIES):
            return "reit"

        if sector in FINANCIAL_SECTORS or any(s in industry for s in FINANCIAL_SECTORS):
            return "financial"

    return "stock"


def provider_asset_identity(info: dict) -> dict:
    if not isinstance(info, dict):
        raise ValueError("Provider asset metadata must be an object")

    def normalized(field: str, *, uppercase: bool = False, limit: int = 200) -> str:
        value = info.get(field)
        if value is None:
            return ""
        if not isinstance(value, str):
            raise ValueError(f"Provider asset metadata field {field} must be a string")
        value = value.strip()
        if len(value) > limit or (value and not value.isprintable()):
            raise ValueError(f"Provider asset metadata field {field} is unsafe")
        return value.upper() if uppercase else value.lower()

    return {
        "schema_version": PROVIDER_ASSET_IDENTITY_SCHEMA_VERSION,
        "quote_type": normalized("quoteType", uppercase=True, limit=40),
        "sector": normalized("sector"),
        "industry": normalized("industry"),
    }


def valid_provider_asset_identity(value: object, ticker: str, asset_type: str) -> bool:
    if not is_brazilian_fii_candidate(ticker):
        return True
    if not isinstance(value, dict) or set(value) != {"schema_version", "quote_type", "sector", "industry"}:
        return False
    try:
        info = {
            "quoteType": value["quote_type"],
            "sector": value["sector"],
            "industry": value["industry"],
        }
        return value == provider_asset_identity(info) and detect_asset_type(ticker, info) == asset_type
    except (KeyError, ValueError):
        return False


def normalize_ticker(ticker: str) -> str:
    t = ticker.upper().strip()
    if re.match(r"^[A-Z]{4}11[BF]?$", t):
        return t + ".SA"
    if re.match(r"^[A-Z]{4}\d{1,2}$", t):
        return t + ".SA"
    return t


def is_brazilian_fii_candidate(ticker: str) -> bool:
    normalized = ticker.upper().strip()
    return re.fullmatch(r"[A-Z]{4}11[BF]?\.SA", normalized) is not None


def is_brazilian_fii_ticker(ticker: str, info: dict | None = None) -> bool:
    if not is_brazilian_fii_candidate(ticker):
        return False
    try:
        return detect_asset_type(ticker, info) == "fii"
    except ValueError:
        return False


def _download_cached(url: str, local_path: str, max_age_hours: int = 24) -> str:
    path = Path(local_path)
    if path.exists():
        age = time.time() - path.stat().st_mtime
        if 0 <= age < max_age_hours * 3600:
            return str(path)

    path.parent.mkdir(parents=True, exist_ok=True)
    resp = requests.get(url, headers=HEADERS, timeout=30)
    resp.raise_for_status()
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_bytes(resp.content)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return str(path)


def cached_artifact_fetched_at(path: str | Path, fallback: str) -> str:
    artifact = Path(path)
    if not artifact.exists():
        return fallback
    fetched_at = datetime.fromtimestamp(artifact.stat().st_mtime, tz=UTC)
    if fetched_at > datetime.now(UTC):
        raise ProviderDataUnavailable("Cached market artifact has a future acquisition time")
    return fetched_at.isoformat(timespec="seconds")


def artifact_sha256(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _artifact_snapshot(path: str | Path) -> tuple[bytes, str, str]:
    artifact = Path(path)
    before = artifact.stat()
    content = artifact.read_bytes()
    after = artifact.stat()
    identity_before = (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns)
    identity_after = (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns)
    if identity_before != identity_after or len(content) != before.st_size:
        raise ProviderDataUnavailable("Cached market artifact changed while it was being read")
    source_fetched_at = cached_artifact_fetched_at(artifact, datetime.now(UTC).isoformat(timespec="seconds"))
    return content, source_fetched_at, hashlib.sha256(content).hexdigest()


def provenance_observation_sha256(source: str, value) -> str:
    payload = json.dumps(
        {"source": source, "value": value},
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def fetch_us_risk_free_rate() -> float:
    try:
        tnx = yf.Ticker("^TNX")
        hist = tnx.history(period="5d", auto_adjust=False, timeout=10)
        if "Close" not in hist.columns:
            raise ProviderDataUnavailable("^TNX response is missing Close")
        try:
            chronological_observation_periods(hist.index, "^TNX response", max_age=timedelta(days=7))
        except FinancialPeriodError as exc:
            raise ProviderDataUnavailable(str(exc)) from exc
        closes = pd.to_numeric(hist["Close"], errors="coerce").dropna()
        if closes.empty:
            raise ProviderDataUnavailable("^TNX response has no observed close")
        try:
            chronological_observation_periods(closes.index, "^TNX close observations", max_age=timedelta(days=7))
        except FinancialPeriodError as exc:
            raise ProviderDataUnavailable(str(exc)) from exc
        observed_at = pd.Timestamp(closes.index[-1])
        observed_at = observed_at.tz_localize(UTC) if observed_at.tzinfo is None else observed_at.tz_convert(UTC)
        now = datetime.now(UTC)
        rate = float(closes.iloc[-1]) / 100
        if not math.isfinite(rate) or rate <= 0 or rate >= 0.50:
            raise ProviderDataUnavailable("^TNX yield is outside the supported range")
        fetched_at = now.isoformat(timespec="seconds")
        exact_observation = [[pd.Timestamp(index).isoformat(), float(value)] for index, value in closes.items()]
        sha256 = provenance_observation_sha256("yfinance:^TNX", exact_observation)
        return SourcedFloat(
            rate,
            source_fetched_at=fetched_at,
            sha256=sha256,
            observation_as_of=observed_at.isoformat(),
        )
    except ProviderDataUnavailable:
        raise
    except Exception as exc:
        raise ProviderDataUnavailable(f"US risk-free rate provider failed ({type(exc).__name__})") from exc


def fetch_us_erp(data_dir: str) -> float:
    local = _download_cached(ERP_URL, os.path.join(data_dir, "cache", "damodaran", "erp_by_month.xlsx"))
    content, source_fetched_at, sha256 = _artifact_snapshot(local)
    df = pd.read_excel(io.BytesIO(content), engine="openpyxl")
    allowed_columns = ("ERP (T12m)", "Implied Premium (FCFE)")
    erp_col = next((candidate for candidate in allowed_columns if candidate in df.columns), None)
    if erp_col is None:
        raise ValueError(
            "Damodaran ERP workbook missing exact ERP column; expected one of "
            f"{allowed_columns}, got {list(df.columns)}"
        )
    values = df[erp_col].dropna()
    if values.empty:
        raise ValueError(f"Damodaran ERP column {erp_col!r} has no values")
    val = values.iloc[-1]
    erp = float(val.strip("%")) / 100 if isinstance(val, str) and "%" in val else float(val)
    if not math.isfinite(erp) or erp <= 0 or erp >= 0.50:
        raise ValueError(f"Damodaran ERP value out of expected decimal range: {erp!r}")
    return SourcedFloat(erp, source_fetched_at=source_fetched_at, sha256=sha256)


def fetch_br_country_risk(data_dir: str) -> float:
    local = _download_cached(CTRY_PREM_URL, os.path.join(data_dir, "cache", "damodaran", "country_premiums.xlsx"))
    try:
        content, source_fetched_at, sha256 = _artifact_snapshot(local)
        df = pd.read_excel(io.BytesIO(content), sheet_name="ERPs by country", header=None, engine="openpyxl")
    except Exception as exc:
        raise ProviderDataUnavailable(f"Country-risk workbook could not be read ({type(exc).__name__})") from exc

    labels = df.map(lambda cell: re.sub(r"\s+", " ", str(cell)).strip().casefold())
    is_country = labels.eq("country")
    is_crp = labels.eq("country risk premium")
    is_header = is_country.any(axis=1) & is_crp.any(axis=1)
    if is_header.sum() != 1 or is_country[is_header].sum(axis=None) != 1 or is_crp[is_header].sum(axis=None) != 1:
        raise ProviderDataUnavailable(
            "Country-risk workbook must contain one header row with one Country and one Country Risk Premium column"
        )
    header_row = is_header.idxmax()
    country_column = is_country.loc[header_row].idxmax()
    crp_column = is_crp.loc[header_row].idxmax()

    countries = labels.loc[header_row + 1 :, country_column]
    matches = df.loc[countries.index[countries.eq("brazil")]]
    if len(matches) != 1:
        raise ProviderDataUnavailable("Country-risk workbook must contain exactly one Brazil row")

    raw = matches.iloc[0][crp_column]
    try:
        if isinstance(raw, str):
            text = raw.strip().replace(",", ".")
            crp = float(text.removesuffix("%"))
            if text.endswith("%"):
                crp /= 100
        else:
            crp = float(raw)
            if crp > 1:
                crp /= 100
    except (TypeError, ValueError) as exc:
        raise ProviderDataUnavailable("Brazil Country Risk Premium is not numeric") from exc
    if not math.isfinite(crp) or crp <= 0 or crp >= 0.50:
        raise ProviderDataUnavailable("Brazil Country Risk Premium is outside the supported range")
    return SourcedFloat(crp, source_fetched_at=source_fetched_at, sha256=sha256)


def fetch_br_risk_free_rate(us_rfr: float = 0.0, br_crp: float = 0.0) -> float:
    del us_rfr, br_crp
    try:
        today = datetime.now(UTC)
        window = {"dataInicial": today - BCB_SELIC_WINDOW, "dataFinal": today}
        resp = requests.get(
            BCB_SELIC_URL, params={key: day.strftime("%d/%m/%Y") for key, day in window.items()}, timeout=10
        )
        resp.raise_for_status()
        rows = resp.json()
        if not isinstance(rows, list) or not rows or not all(isinstance(row, dict) and "valor" in row for row in rows):
            raise ProviderDataUnavailable("BCB SELIC response has an unexpected shape")
        data = rows[-1:]
        rate = float(str(data[0]["valor"]).replace(",", ".")) / 100
        if not math.isfinite(rate) or rate <= 0 or rate >= 0.50:
            raise ProviderDataUnavailable("BCB SELIC value is outside the supported range")
        fetched_at = datetime.now(UTC).isoformat(timespec="seconds")
        sha256 = provenance_observation_sha256(BCB_SELIC_URL, data)
        observation_as_of = None
        if data[0].get("data"):
            try:
                observed_at = datetime.strptime(str(data[0]["data"]), "%d/%m/%Y").replace(tzinfo=UTC)
            except ValueError as exc:
                raise ProviderDataUnavailable("BCB SELIC observation date is malformed") from exc
            if observed_at > datetime.now(UTC) + timedelta(days=1):
                raise ProviderDataUnavailable("BCB SELIC observation date is in the future")
            observation_as_of = observed_at.date().isoformat()
        return SourcedFloat(
            rate,
            source_fetched_at=fetched_at,
            sha256=sha256,
            observation_as_of=observation_as_of,
        )
    except ProviderDataUnavailable:
        raise
    except Exception as exc:
        raise ProviderDataUnavailable(f"BCB SELIC provider failed ({type(exc).__name__})") from exc


def fetch_market_data(
    data_dir: str,
    *,
    require_brazil: bool = True,
    cancel_check: Callable[[], None] | None = None,
) -> MarketData:
    check = cancel_check or (lambda: None)
    check()
    rfr_observation = fetch_us_risk_free_rate()
    check()
    rfr = float(rfr_observation)
    rfr_retrieved_at = datetime.now(UTC).isoformat(timespec="seconds")
    erp_observation = fetch_us_erp(data_dir)
    check()
    erp = float(erp_observation)
    erp_retrieved_at = datetime.now(UTC).isoformat(timespec="seconds")
    cr_observation = fetch_br_country_risk(data_dir) if require_brazil else None
    check()
    cr = float(cr_observation) if cr_observation is not None else 0.0
    crp_retrieved_at = datetime.now(UTC).isoformat(timespec="seconds") if require_brazil else None
    erp_path = Path(data_dir) / "cache" / "damodaran" / "erp_by_month.xlsx"
    crp_path = Path(data_dir) / "cache" / "damodaran" / "country_premiums.xlsx"
    erp_fetched_at = (
        erp_observation.source_fetched_at
        if isinstance(erp_observation, SourcedFloat)
        else cached_artifact_fetched_at(erp_path, erp_retrieved_at)
    )
    erp_sha256 = erp_observation.sha256 if isinstance(erp_observation, SourcedFloat) else artifact_sha256(erp_path)
    crp_fetched_at = (
        cr_observation.source_fetched_at
        if isinstance(cr_observation, SourcedFloat)
        else cached_artifact_fetched_at(crp_path, crp_retrieved_at)
        if require_brazil
        else None
    )
    crp_sha256 = (
        cr_observation.sha256
        if isinstance(cr_observation, SourcedFloat)
        else artifact_sha256(crp_path)
        if require_brazil
        else None
    )
    rfr_fetched_at = (
        rfr_observation.source_fetched_at if isinstance(rfr_observation, SourcedFloat) else rfr_retrieved_at
    )
    required_source_times = [rfr_fetched_at, erp_fetched_at]
    if crp_fetched_at is not None:
        required_source_times.append(crp_fetched_at)
    fetched_at = min(required_source_times, key=lambda value: datetime.fromisoformat(value))
    provenance = {
        "us_risk_free_rate": {
            "status": "observed",
            "source": "yfinance:^TNX",
            "retrieved_at": rfr_retrieved_at,
            "source_fetched_at": rfr_fetched_at,
            "observation_as_of": (
                rfr_observation.observation_as_of if isinstance(rfr_observation, SourcedFloat) else None
            ),
            "sha256": (
                rfr_observation.sha256
                if isinstance(rfr_observation, SourcedFloat)
                else provenance_observation_sha256("yfinance:^TNX", rfr)
            ),
        },
        "us_erp": {
            "status": "observed",
            "source": ERP_URL,
            "retrieved_at": erp_retrieved_at,
            "source_fetched_at": erp_fetched_at,
            "sha256": erp_sha256,
        },
        "br_country_risk": {
            "status": "observed" if require_brazil else "not_required",
            "source": CTRY_PREM_URL if require_brazil else None,
            "retrieved_at": crp_retrieved_at,
            "source_fetched_at": crp_fetched_at,
            "sha256": crp_sha256,
        },
    }
    br_rfr = None
    if require_brazil:
        try:
            br_rfr_observation = fetch_br_risk_free_rate()
            check()
            br_rfr = float(br_rfr_observation)
            br_rfr_retrieved_at = datetime.now(UTC).isoformat(timespec="seconds")
            provenance["br_risk_free_rate"] = {
                "status": "observed",
                "source": BCB_SELIC_URL,
                "retrieved_at": br_rfr_retrieved_at,
                "source_fetched_at": (
                    br_rfr_observation.source_fetched_at
                    if isinstance(br_rfr_observation, SourcedFloat)
                    else br_rfr_retrieved_at
                ),
                "observation_as_of": (
                    br_rfr_observation.observation_as_of if isinstance(br_rfr_observation, SourcedFloat) else None
                ),
                "sha256": (
                    br_rfr_observation.sha256
                    if isinstance(br_rfr_observation, SourcedFloat)
                    else provenance_observation_sha256(BCB_SELIC_URL, br_rfr)
                ),
            }
        except StockSelectionAbandoned:
            raise
        except ProviderDataUnavailable:
            provenance["br_risk_free_rate"] = {
                "status": "unavailable",
                "source": BCB_SELIC_URL,
                "retrieved_at": datetime.now(UTC).isoformat(timespec="seconds"),
                "source_fetched_at": None,
                "sha256": None,
                "reason": "provider_unavailable",
            }
    else:
        provenance["br_risk_free_rate"] = {
            "status": "not_required",
            "source": None,
            "retrieved_at": None,
            "source_fetched_at": None,
            "sha256": None,
        }
    check()
    return MarketData(
        us_risk_free_rate=rfr,
        us_erp=erp,
        br_country_risk=cr,
        br_risk_free_rate=br_rfr,
        fetched_at=fetched_at,
        provenance=provenance,
    )


def _safe_get(df: pd.DataFrame, key: str, col: int = 0) -> float:
    if key in df.index:
        val = df.loc[key].iloc[col]
        if pd.notna(val):
            return float(val)
    return 0.0


def _safe_get_optional(df: pd.DataFrame, key: str, col: int = 0) -> float | None:
    if key not in df.index:
        return None
    try:
        val = df.loc[key].iloc[col]
    except IndexError:
        return None
    if pd.isna(val):
        return None
    return float(val)


def _get_common_net_income(income_stmt: pd.DataFrame, col: int = 0) -> float:
    """Damodaran FCFE and excess-return models: net income attributable to common equity."""
    common_ni = _safe_get_optional(income_stmt, NET_INCOME_COMMON_KEY, col)
    if common_ni is not None:
        return common_ni
    return _safe_get(income_stmt, NET_INCOME_KEY, col)


def _finite_positive_shares(value) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        shares = float(value)
    except (TypeError, ValueError):
        return None
    if not np.isfinite(shares) or shares <= 0:
        return None
    return shares


def _validated_beta(value) -> float:
    if isinstance(value, bool):
        raise ProviderDataUnavailable("Beta is unavailable")
    try:
        beta = float(value)
    except (TypeError, ValueError) as exc:
        raise ProviderDataUnavailable("Beta is unavailable") from exc
    if not math.isfinite(beta) or beta < -5 or beta > 10:
        raise ProviderDataUnavailable("Beta is outside the supported range")
    return beta


def _validated_currency(value) -> str:
    if not isinstance(value, str):
        raise ProviderDataUnavailable("Price currency is unavailable")
    currency = value.strip().upper()
    if re.fullmatch(r"[A-Za-z]{3}", currency) is None:
        raise ProviderDataUnavailable("Price currency is malformed")
    return currency


def _normalized_statement_currency(value) -> str | None:
    if not isinstance(value, str):
        return None
    currency = value.strip().upper()
    return currency if re.fullmatch(r"[A-Za-z]{3}", currency) is not None else None


def _require_matching_statement_currency(value, price_currency: str) -> str:
    statement_currency = _normalized_statement_currency(value)
    if statement_currency is None:
        raise ProviderDataUnavailable("Financial statement currency is unavailable or malformed")
    if statement_currency != price_currency:
        raise ProviderDataUnavailable("Financial statement currency differs from the price currency")
    return statement_currency


def _latest_positive_close(history: pd.DataFrame) -> float:
    if history is None or history.empty or "Close" not in history.columns:
        raise ProviderDataUnavailable("Current price history is unavailable")
    try:
        chronological_observation_periods(history.index, "Current price history", max_age=timedelta(days=7))
    except FinancialPeriodError as exc:
        raise ProviderDataUnavailable(str(exc)) from exc
    closes = pd.to_numeric(history["Close"], errors="coerce").dropna()
    if closes.empty:
        raise ProviderDataUnavailable("Current price history has no finite close")
    try:
        chronological_observation_periods(closes.index, "Current price observations", max_age=timedelta(days=7))
    except FinancialPeriodError as exc:
        raise ProviderDataUnavailable(str(exc)) from exc
    price = float(closes.iloc[-1])
    if not math.isfinite(price) or price <= 0:
        raise ProviderDataUnavailable("Current price is not finite and positive")
    return price


def _finite_row_value(frame: pd.DataFrame, col: int, *labels: str) -> float | None:
    for label in labels:
        if label not in frame.index:
            continue
        try:
            value = float(frame.loc[label].iloc[col])
        except (IndexError, TypeError, ValueError):
            continue
        if math.isfinite(value):
            return value
    return None


def _require_finite_row(frame: pd.DataFrame, col: int, *labels: str) -> None:
    if _finite_row_value(frame, col, *labels) is None:
        raise ProviderDataUnavailable("Required statement field is unavailable: " + " or ".join(labels))


def _require_fcfe_inputs(
    income: pd.DataFrame,
    balance_sheet: pd.DataFrame,
    cash_flow: pd.DataFrame,
    col: int = 0,
) -> None:
    if income is None or income.empty or cash_flow is None or cash_flow.empty:
        raise ProviderDataUnavailable("Complete income and cash-flow statements are required")
    try:
        require_aligned_annual_periods({"income": income, "cash flow": cash_flow}, 1)
    except FinancialPeriodError as exc:
        raise ProviderDataUnavailable(str(exc)) from exc
    _require_finite_row(income, col, NET_INCOME_COMMON_KEY, NET_INCOME_KEY)
    _require_finite_row(cash_flow, col, DEPRECIATION_KEY, DEPRECIATION_ALT_KEY)
    _require_finite_row(cash_flow, col, CAPEX_KEY)
    if _finite_row_value(cash_flow, col, NET_DEBT_ISSUANCE_KEY, NET_DEBT_ISSUANCE_ALT_KEY) is None:
        _require_finite_row(cash_flow, col, NET_ST_DEBT_KEY)
        _require_finite_row(cash_flow, col, NET_LT_DEBT_KEY)
    if _finite_row_value(cash_flow, col, CHANGE_IN_WC_KEY) is None:
        if balance_sheet is None or balance_sheet.empty:
            raise ProviderDataUnavailable("Working-capital fallback requires a balance sheet")
        try:
            require_aligned_annual_periods(
                {"income": income, "balance sheet": balance_sheet, "cash flow": cash_flow},
                1,
            )
            require_aligned_annual_periods({"balance sheet": balance_sheet}, 2)
        except FinancialPeriodError as exc:
            raise ProviderDataUnavailable(str(exc)) from exc
        _require_finite_row(balance_sheet, col, TOTAL_CURRENT_ASSETS_KEY)
        _require_finite_row(balance_sheet, col, TOTAL_CURRENT_LIABILITIES_KEY)
        _require_finite_row(balance_sheet, col + 1, TOTAL_CURRENT_ASSETS_KEY)
        _require_finite_row(balance_sheet, col + 1, TOTAL_CURRENT_LIABILITIES_KEY)


def _require_stock_valuation_inputs(
    income: pd.DataFrame,
    balance_sheet: pd.DataFrame,
    cash_flow: pd.DataFrame,
) -> None:
    if (
        income is None
        or income.empty
        or balance_sheet is None
        or balance_sheet.empty
        or cash_flow is None
        or cash_flow.empty
    ):
        raise ProviderDataUnavailable("Complete income, balance-sheet, and cash-flow statements are required")
    try:
        require_aligned_annual_periods(
            {"income": income, "balance sheet": balance_sheet, "cash flow": cash_flow},
            1,
        )
    except FinancialPeriodError as exc:
        raise ProviderDataUnavailable(str(exc)) from exc
    _require_fcfe_inputs(income, balance_sheet, cash_flow)
    _require_finite_row(balance_sheet, 0, STOCKHOLDERS_EQUITY_KEY)
    _require_finite_row(cash_flow, 0, DIVIDENDS_PAID_KEY)


def _require_financial_valuation_inputs(
    income: pd.DataFrame,
    balance_sheet: pd.DataFrame,
    cash_flow: pd.DataFrame,
) -> None:
    if (
        income is None
        or income.empty
        or balance_sheet is None
        or balance_sheet.empty
        or cash_flow is None
        or cash_flow.empty
    ):
        raise ProviderDataUnavailable("Complete financial statements are required")
    try:
        require_aligned_annual_periods(
            {"income": income, "balance sheet": balance_sheet, "cash flow": cash_flow},
            1,
        )
    except FinancialPeriodError as exc:
        raise ProviderDataUnavailable(str(exc)) from exc
    _require_finite_row(income, 0, NET_INCOME_COMMON_KEY, NET_INCOME_KEY)
    _require_finite_row(balance_sheet, 0, STOCKHOLDERS_EQUITY_KEY)
    _require_finite_row(cash_flow, 0, DIVIDENDS_PAID_KEY)


def _unknown_for_invalid_shares(result: TickerResult, warnings_list: list[str]) -> TickerResult:
    reason = "Shares outstanding unavailable or invalid - valuation skipped"
    warnings_list.append(reason)
    _record_safe_row_error(
        result,
        f"{result.type.upper()} valuation" if result.type == "fii" else f"{result.type.title()} valuation",
        ProviderDataUnavailable(reason),
    )
    result.warnings = warnings_list
    return result


def _unavailable_result(
    result: TickerResult,
    warnings_list: list[str],
    context: str,
    reason: str,
) -> TickerResult:
    warnings_list.append(reason)
    _record_safe_row_error(result, context, ProviderDataUnavailable(reason))
    result.warnings = warnings_list
    return result


def calculate_fcfe(
    income_stmt: pd.DataFrame,
    balance_sheet: pd.DataFrame,
    cash_flow: pd.DataFrame,
) -> tuple[float, float, float, float, float, float]:
    _require_fcfe_inputs(income_stmt, balance_sheet, cash_flow)
    net_income = _get_common_net_income(income_stmt)

    depreciation = _finite_row_value(cash_flow, 0, DEPRECIATION_KEY, DEPRECIATION_ALT_KEY)
    assert depreciation is not None

    capex = _safe_get(cash_flow, CAPEX_KEY)
    capex = -abs(capex) if capex != 0 else 0.0

    delta_wc_raw = _safe_get_optional(cash_flow, CHANGE_IN_WC_KEY)
    delta_wc = 0.0 if delta_wc_raw is None else delta_wc_raw
    if delta_wc_raw is None:
        try:
            ca_curr = _safe_get(balance_sheet, TOTAL_CURRENT_ASSETS_KEY, 0)
            cl_curr = _safe_get(balance_sheet, TOTAL_CURRENT_LIABILITIES_KEY, 0)
            ca_prev = _safe_get(balance_sheet, TOTAL_CURRENT_ASSETS_KEY, 1)
            cl_prev = _safe_get(balance_sheet, TOTAL_CURRENT_LIABILITIES_KEY, 1)
            delta_wc = -((ca_curr - cl_curr) - (ca_prev - cl_prev))
        except (IndexError, KeyError):
            pass

    aggregate_debt = _finite_row_value(cash_flow, 0, NET_DEBT_ISSUANCE_KEY, NET_DEBT_ISSUANCE_ALT_KEY)
    if aggregate_debt is not None:
        net_debt_issued = aggregate_debt
    else:
        st_debt = _safe_get(cash_flow, NET_ST_DEBT_KEY)
        lt_debt = _safe_get(cash_flow, NET_LT_DEBT_KEY)
        net_debt_issued = st_debt + lt_debt

    fcfe = net_income + depreciation + capex + delta_wc + net_debt_issued

    return fcfe, net_income, depreciation, capex, delta_wc, net_debt_issued


def calculate_roic(
    income_stmt: pd.DataFrame,
    balance_sheet: pd.DataFrame,
) -> tuple[float | None, float | None]:
    try:
        require_aligned_annual_periods({"income": income_stmt, "balance sheet": balance_sheet}, 1)
        if balance_sheet.shape[1] >= 2:
            require_aligned_annual_periods({"balance sheet": balance_sheet}, 2)
    except FinancialPeriodError:
        return None, None

    op_income = _safe_get_optional(income_stmt, OPERATING_INCOME_KEY)
    if op_income is None:
        op_income = _safe_get_optional(income_stmt, EBIT_KEY)
    if op_income is None:
        return None, None

    tax_provision = _safe_get_optional(income_stmt, TAX_PROVISION_KEY)
    pretax_income = _safe_get_optional(income_stmt, PRETAX_INCOME_KEY)
    if tax_provision is None or pretax_income is None or pretax_income <= 0 or tax_provision < 0:
        return None, None
    effective_tax = tax_provision / pretax_income
    if not math.isfinite(effective_tax) or effective_tax < 0 or effective_tax > 1:
        return None, None

    nopat = op_income * (1 - effective_tax)

    required_capital_periods = min(2, balance_sheet.shape[1])
    invested_capital_values = []
    for col in range(required_capital_periods):
        equity = _finite_row_value(balance_sheet, col, STOCKHOLDERS_EQUITY_KEY)
        debt = _finite_row_value(balance_sheet, col, TOTAL_DEBT_KEY)
        cash = _finite_row_value(balance_sheet, col, CASH_KEY, CASH_ALT_KEY)
        if equity is None or debt is None or cash is None:
            return None, None
        invested_capital_values.append(equity + debt - cash)

    if len(invested_capital_values) != required_capital_periods:
        return None, None

    invested_capital = sum(invested_capital_values) / len(invested_capital_values)
    if invested_capital <= 0:
        return None, None

    roic = nopat / invested_capital
    return roic, invested_capital


def calculate_growth_params(
    income_stmt: pd.DataFrame,
    balance_sheet: pd.DataFrame,
    cash_flow: pd.DataFrame,
    earnings_cagr: float | None = None,
    roic: float | None = None,
) -> tuple[float, float, float, float, list[str]]:
    try:
        require_aligned_annual_periods(
            {"income": income_stmt, "balance sheet": balance_sheet, "cash flow": cash_flow},
            1,
        )
        if balance_sheet.shape[1] >= 2:
            require_aligned_annual_periods({"balance sheet": balance_sheet}, 2)
    except FinancialPeriodError as exc:
        raise ProviderDataUnavailable(str(exc)) from exc

    warnings: list[str] = []
    net_income = _get_common_net_income(income_stmt)
    dividends = _safe_get(cash_flow, DIVIDENDS_PAID_KEY)

    if net_income > 0:
        retention = 1.0 - abs(dividends) / net_income
        retention = max(0.0, min(1.0, retention))
    else:
        retention = 0.0
        warnings.append("Net income ≤ 0 — growth rate set to 0%")

    equity_vals = [
        value
        for col in range(min(2, balance_sheet.shape[1]))
        if (value := _finite_row_value(balance_sheet, col, STOCKHOLDERS_EQUITY_KEY)) is not None
    ]
    avg_equity = sum(equity_vals) / len(equity_vals) if equity_vals else 0.0

    roe = net_income / avg_equity if avg_equity > 0 and net_income > 0 else 0.0

    if roic is not None and math.isfinite(roic):
        fcfe_growth = retention * roic
        equity_distorted = avg_equity > 0 and avg_equity < net_income / 3
        if roe > 0.40 or equity_distorted:
            warnings.append(f"ROE ({roe:.0%}) distorted — using ROIC ({roic:.1%})")
    else:
        fcfe_growth = retention * roe
        if roic is None:
            warnings.append("ROIC unavailable (missing operating income or balance sheet data) — using ROE")

    if earnings_cagr is not None and earnings_cagr > 0 and fcfe_growth > 0 and fcfe_growth > earnings_cagr * 2:
        warnings.append(f"Growth rate ({fcfe_growth:.1%}) significantly exceeds earnings CAGR ({earnings_cagr:.1%})")

    return retention, roe, fcfe_growth, dividends, warnings


def project_and_discount_fcfe(
    fcfe: float,
    growth_rate: float,
    cost_of_equity: float,
    perpetual_growth: float,
    years: int,
) -> float | None:
    result = _dcf_two_stage(fcfe, growth_rate, cost_of_equity, perpetual_growth, years)
    return None if result == float("inf") else result


def _dcf_two_stage(
    fcfe: float,
    growth_rate: float,
    cost_of_equity: float,
    perpetual_growth: float,
    years: int,
) -> float:
    inputs = (fcfe, growth_rate, cost_of_equity, perpetual_growth)
    if not all(math.isfinite(value) for value in inputs) or years < 1 or cost_of_equity <= -1:
        return float("inf")
    proj = fcfe
    pv = 0.0
    for t in range(1, years + 1):
        fade_frac = (t - 1) / max(years - 1, 1)
        g_t = growth_rate * (1 - fade_frac) + perpetual_growth * fade_frac
        if g_t <= -1:
            return float("inf")
        proj *= 1 + g_t
        pv += proj / (1 + cost_of_equity) ** t
        if not math.isfinite(proj) or not math.isfinite(pv):
            return float("inf")
    denom = cost_of_equity - perpetual_growth
    if denom <= 0.005:
        return float("inf")
    tv = proj * (1 + perpetual_growth) / denom
    return pv + tv / (1 + cost_of_equity) ** years


def _scenario_fade_horizons(
    years: int,
    *,
    bear_growth: float,
    bull_growth: float,
    terminal_growth: float,
) -> tuple[int, int]:
    short_horizon = max(1, int(years * (1 - SCENARIO_CAP_DELTA)))
    long_horizon = max(1, math.ceil(years * (1 + SCENARIO_CAP_DELTA)))
    if bear_growth < terminal_growth:
        bear_years = long_horizon
    elif bear_growth > terminal_growth:
        bear_years = short_horizon
    else:
        bear_years = years
    if bull_growth > terminal_growth:
        bull_years = long_horizon
    elif bull_growth < terminal_growth:
        bull_years = short_horizon
    else:
        bull_years = years
    return bear_years, bull_years


def dcf_two_stage_scenarios(
    fcfe: float,
    growth_rate: float,
    cost_of_equity: float,
    perpetual_growth: float,
    years: int,
) -> tuple[float | None, float | None]:
    """Damodaran, "Valuation Uncertainty": bear and bull growth, CoE and fade-horizon scenarios."""
    growth_delta = abs(growth_rate) * SCENARIO_GROWTH_DELTA
    bear_growth = growth_rate - growth_delta
    bull_growth = growth_rate + growth_delta
    coe_delta = abs(cost_of_equity) * SCENARIO_COE_DELTA
    bear_coe = cost_of_equity + coe_delta
    bull_coe = cost_of_equity - coe_delta
    bear_years, bull_years = _scenario_fade_horizons(
        years,
        bear_growth=bear_growth,
        bull_growth=bull_growth,
        terminal_growth=perpetual_growth,
    )

    bear_pv = project_and_discount_fcfe(fcfe, bear_growth, bear_coe, perpetual_growth, bear_years)
    bull_pv = project_and_discount_fcfe(fcfe, bull_growth, bull_coe, perpetual_growth, bull_years)
    return bear_pv, bull_pv


def ddm_h_model_scenarios(
    annual_div: float,
    coe: float,
    g_long: float,
    g_short: float | None,
    years: int,
) -> tuple[float | None, float | None]:
    if g_short is None:
        bear_g_s = g_long
        bull_g_s = g_long
    else:
        growth_delta = abs(g_short) * SCENARIO_GROWTH_DELTA
        bear_g_s = g_short - growth_delta
        bull_g_s = g_short + growth_delta
    coe_delta = abs(coe) * SCENARIO_COE_DELTA
    bear_coe = coe + coe_delta
    bull_coe = coe - coe_delta
    bear_years, bull_years = _scenario_fade_horizons(
        years,
        bear_growth=bear_g_s,
        bull_growth=bull_g_s,
        terminal_growth=g_long,
    )

    bear_pv, _ = _ddm_h_model(annual_div, bear_coe, g_long, bear_g_s, bear_years)
    bull_pv, _ = _ddm_h_model(annual_div, bull_coe, g_long, bull_g_s, bull_years)
    return bear_pv, bull_pv


def reverse_dcf(
    fcfe: float,
    cost_of_equity: float,
    market_cap: float,
    perpetual_growth: float = PERPETUAL_GROWTH_RATE,
    years: int = PROJECTION_YEARS,
    max_iter: int = 100,
) -> float | None:
    inputs = (fcfe, cost_of_equity, market_cap, perpetual_growth)
    if not all(math.isfinite(value) for value in inputs) or market_cap <= 0 or fcfe <= 0:
        return None

    tol = market_cap * 1e-6
    lo, hi = REVERSE_DCF_GROWTH_MIN, REVERSE_DCF_GROWTH_MAX
    lo_value = _dcf_two_stage(fcfe, lo, cost_of_equity, perpetual_growth, years)
    hi_value = _dcf_two_stage(fcfe, hi, cost_of_equity, perpetual_growth, years)
    if not math.isfinite(lo_value) or not math.isfinite(hi_value):
        return None
    if market_cap < lo_value - tol or market_cap > hi_value + tol:
        return None
    if abs(lo_value - market_cap) <= tol:
        return lo
    if abs(hi_value - market_cap) <= tol:
        return hi
    mid = 0.0

    for _ in range(max_iter):
        mid = (lo + hi) / 2
        val = _dcf_two_stage(fcfe, mid, cost_of_equity, perpetual_growth, years)
        if val == float("inf"):
            hi = mid
            continue
        if abs(val - market_cap) < tol:
            break
        if val > market_cap:
            hi = mid
        else:
            lo = mid

    val = _dcf_two_stage(fcfe, mid, cost_of_equity, perpetual_growth, years)
    if val == float("inf") or abs(val - market_cap) > tol * 1000:
        return None
    return mid


def reverse_dcf_coe(
    fcfe: float,
    growth_rate: float,
    market_cap: float,
    perpetual_growth: float = PERPETUAL_GROWTH_RATE,
    years: int = PROJECTION_YEARS,
    max_iter: int = 100,
) -> float | None:
    if market_cap <= 0 or fcfe <= 0:
        return None

    tol = market_cap * 1e-6
    lo, hi = 0.01, 0.50
    mid = 0.10

    for _ in range(max_iter):
        mid = (lo + hi) / 2
        val = _dcf_two_stage(fcfe, growth_rate, mid, perpetual_growth, years)
        if val == float("inf"):
            lo = mid
            continue
        if abs(val - market_cap) < tol:
            break
        if val > market_cap:
            lo = mid
        else:
            hi = mid

    val = _dcf_two_stage(fcfe, growth_rate, mid, perpetual_growth, years)
    if val == float("inf") or abs(val - market_cap) > tol * 1000:
        return None
    return mid


def reverse_dcf_cap(
    fcfe: float,
    growth_rate: float,
    cost_of_equity: float,
    market_cap: float,
    perpetual_growth: float = PERPETUAL_GROWTH_RATE,
) -> int | None:
    """Mauboussin expectations framework: implied competitive advantage period."""
    if market_cap <= 0 or fcfe <= 0 or growth_rate <= perpetual_growth:
        return None

    best_years, best_diff = 1, float("inf")

    for y in range(1, 31):
        val = _dcf_two_stage(fcfe, growth_rate, cost_of_equity, perpetual_growth, y)
        if val == float("inf"):
            continue
        diff = abs(val - market_cap)
        if diff < best_diff:
            best_years, best_diff = y, diff

    if best_diff > market_cap * 0.15:
        return None
    return best_years


def calculate_earnings_growth(ticker_obj: yf.Ticker, years: int = 4) -> float | None:
    try:
        financials = ticker_obj.financials
        if financials.empty or (
            NET_INCOME_KEY not in financials.index and NET_INCOME_COMMON_KEY not in financials.index
        ):
            return None

        newest_periods = statement_periods(financials, "income")[:years]
        selected = complete_finite_alias_row(
            financials,
            (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
            offset=0,
            count=len(newest_periods),
        )
        if selected is None:
            return None
        newest_values = selected[1]
        observations = list(reversed(list(zip(newest_periods, newest_values))))
        if len(observations) < 2:
            return None
        start_period, start = observations[0]
        end_period, end = observations[-1]
        if not math.isfinite(start) or not math.isfinite(end) or start <= 0 or end <= 0:
            return None
        elapsed_years = elapsed_fiscal_years(start_period, end_period)
        if elapsed_years is None:
            return None
        return (end / start) ** (1 / elapsed_years) - 1
    except MarketDataFault:
        raise
    except Exception:
        return None


def calculate_dividend_metrics(ticker_obj: yf.Ticker) -> tuple[float, float | None]:
    try:
        divs = ticker_obj.dividends.copy()
        if divs.empty:
            return 0.0, None
        try:
            chronological_observation_periods(divs.index, "Dividend history")
        except FinancialPeriodError:
            return 0.0, None

        if divs.index.tz is not None:
            divs.index = divs.index.tz_localize(None)
        divs = pd.to_numeric(divs, errors="coerce")

        if getattr(ticker_obj, "dividend_observation_kind", "cash_events") == "annual_fiscal":
            periods = [pd.Timestamp(value).normalize() for value in divs.index]
            if len(set(periods)) != len(periods):
                return 0.0, None
            if periods[-1] > datetime.now(UTC).replace(tzinfo=None):
                return 0.0, None
            annual_div = float(divs.iloc[-1])
            yearly = divs.iloc[-5:]
            yearly_periods = periods[-len(yearly) :]
            consecutive = annual_periods_are_consecutive(yearly_periods) and bool((yearly > 0).all())
        else:
            if not np.isfinite(divs.to_numpy(dtype=float)).all() or (divs < 0).any():
                return 0.0, None
            now = datetime.now(UTC)
            one_year_ago = now.replace(tzinfo=None) - timedelta(days=365)
            annual_div = float(divs[divs.index >= one_year_ago].sum())
            years = divs.index.year
            in_window = divs[(years >= now.year - 5) & (years < now.year)]
            totals = in_window.groupby(in_window.index.year).sum()
            paid_years = totals.index[totals > 0]
            first_year = int(paid_years[0]) if len(paid_years) else now.year
            yearly = totals.reindex(range(first_year, now.year), fill_value=0.0)
            consecutive = bool((yearly > 0).all())

        if not math.isfinite(annual_div) or annual_div < 0:
            return 0.0, None

        cagr = None
        if consecutive and len(yearly) >= 2 and np.isfinite(yearly.to_numpy(dtype=float)).all():
            start, end = float(yearly.iloc[0]), float(yearly.iloc[-1])
            if start > 0 and end > 0:
                elapsed_years = (
                    elapsed_fiscal_years(yearly_periods[0], yearly_periods[-1])
                    if getattr(ticker_obj, "dividend_observation_kind", "cash_events") == "annual_fiscal"
                    else float(len(yearly) - 1)
                )
                if elapsed_years:
                    cagr = (end / start) ** (1 / elapsed_years) - 1
                    if not math.isfinite(cagr):
                        cagr = None

        return annual_div, cagr
    except MarketDataFault:
        raise
    except Exception:
        return 0.0, None


_PE_BOUNDS = (0.0, 1000.0)
_DILUTED_SHARES_KEYS_PE = ("Diluted Average Shares", "Basic Average Shares")
_PE_CLOSE_MAX_LAG_DAYS = 7
_PE_HISTORY_MAX_PERIODS = 5


def _select_pe_history_rows(
    income_stmt: pd.DataFrame,
    eligible_indices: set[int],
) -> tuple[tuple[float | None, ...], tuple[float | None, ...]] | None:
    def candidates(labels: tuple[str, ...]) -> list[tuple[float | None, ...]]:
        rows: list[tuple[float | None, ...]] = []
        for label in labels:
            selected = finite_alias_row_with_gaps(
                income_stmt,
                (label,),
                minimum_finite=1,
                eligible_indices=eligible_indices,
                require_positive=True,
            )
            if selected is not None:
                rows.append(selected[1])
        return rows

    net_income_candidates = candidates((NET_INCOME_COMMON_KEY, NET_INCOME_KEY))
    share_candidates = candidates(_DILUTED_SHARES_KEYS_PE)
    for net_income_values in net_income_candidates:
        for share_values in share_candidates:
            common_observations = sum(
                net_income_values[index] is not None
                and net_income_values[index] > 0
                and share_values[index] is not None
                and share_values[index] > 0
                for index in eligible_indices
            )
            if common_observations >= 3:
                return net_income_values, share_values
    return None


def _compute_pe_history_from_data(
    income_stmt: pd.DataFrame,
    closing_prices: pd.Series,
    current_pe: float | None,
) -> dict | None:
    """Damodaran, Investment Valuation, Ch. 18: historical P/E band of relative valuation."""
    if income_stmt is None or income_stmt.empty or closing_prices.empty:
        return None

    def calendar_date(value: object) -> pd.Timestamp:
        timestamp = pd.Timestamp(value)
        if timestamp.tzinfo is not None:
            timestamp = timestamp.tz_localize(None)
        return timestamp.normalize()

    try:
        price_index = pd.DatetimeIndex(
            [calendar_date(value) if not pd.isna(value) else pd.NaT for value in closing_prices.index]
        )
        prices = pd.Series(
            pd.to_numeric(closing_prices, errors="coerce").to_numpy(),
            index=price_index,
        )
        prices = prices[~prices.index.isna()].sort_index()
    except (TypeError, ValueError):
        return None
    prices = prices[np.isfinite(prices) & (prices > 0)]
    if prices.empty:
        return None

    matched_closes: dict[int, tuple[pd.Timestamp, float]] = {}
    for col_idx in range(income_stmt.shape[1]):
        try:
            fiscal_period = calendar_date(income_stmt.columns[col_idx])
        except (TypeError, ValueError):
            continue
        matching = prices[
            (prices.index <= fiscal_period)
            & (prices.index >= fiscal_period - pd.Timedelta(days=_PE_CLOSE_MAX_LAG_DAYS))
        ]
        if not matching.empty:
            matched_closes[col_idx] = (fiscal_period, float(matching.iloc[-1]))

    eligible_indices = set(matched_closes)
    selected_rows = _select_pe_history_rows(income_stmt, eligible_indices)
    if selected_rows is None:
        return None
    net_income_values, share_values = selected_rows

    periods_data: list[tuple[pd.Timestamp, float]] = []
    for col_idx in range(income_stmt.shape[1]):
        close_match = matched_closes.get(col_idx)
        if close_match is None:
            continue
        fiscal_period, fiscal_period_price = close_match

        ni = net_income_values[col_idx]
        if ni is None or ni <= 0:
            continue

        shares = share_values[col_idx]
        if shares is None or shares <= 0:
            continue

        eps = ni / shares
        if eps <= 0:
            continue
        pe = published_finite_value(fiscal_period_price / eps, 2)
        if pe is None or pe <= _PE_BOUNDS[0] or pe > _PE_BOUNDS[1]:
            continue
        periods_data.append((fiscal_period, pe))

    periods_data = sorted(periods_data, key=lambda item: item[0])[-_PE_HISTORY_MAX_PERIODS:]
    if len(periods_data) < 3:
        return None

    pe_values = [pe for _, pe in periods_data]
    median = float(np.median(pe_values))
    p25 = float(np.percentile(pe_values, 25))
    p75 = float(np.percentile(pe_values, 75))

    published_current_pe = published_finite_value(current_pe, 2)
    if published_current_pe is not None and not (_PE_BOUNDS[0] < published_current_pe <= _PE_BOUNDS[1]):
        published_current_pe = None
    current_percentile: float | None = None
    if published_current_pe is not None:
        n_below = sum(1 for v in pe_values if v < published_current_pe)
        n_at = sum(1 for v in pe_values if v == published_current_pe)
        current_percentile = (n_below + n_at * 0.5) / len(pe_values)

    return {
        "values": pe_values,
        "p25": published_finite_value(p25, 2),
        "median": published_finite_value(median, 2),
        "p75": published_finite_value(p75, 2),
        "current": published_current_pe,
        "current_percentile": (
            published_finite_value(current_percentile, 2) if current_percentile is not None else None
        ),
    }


def compute_pe_history(
    ticker_obj: yf.Ticker,
    current_pe: float | None,
) -> dict | None:
    try:
        income = ticker_obj.financials
        hist = ticker_obj.history(period="6y")
        if income is None or income.empty or hist.empty or "Close" not in hist.columns:
            return None
        return _compute_pe_history_from_data(income, hist["Close"], current_pe)
    except MarketDataFault:
        raise
    except Exception:
        return None


def value_stock(
    ticker: str,
    market: MarketData,
    cfg: ValuationConfig,
    info: dict | None = None,
    ticker_obj=None,
) -> TickerResult:
    """Damodaran FCFE model with CAPM cost of equity."""
    result = TickerResult(ticker=ticker, type="stock", model="fcfe")
    warnings_list: list[str] = []

    try:
        t = ticker_obj or yf.Ticker(yfinance_provider_ticker(ticker))
        if info is None:
            info = t.info or {}

        result.name = security_name_from_info(info, ticker)
        result.currency = _validated_currency(info.get("currency"))
        result.statement_currency = _require_matching_statement_currency(info.get("financialCurrency"), result.currency)

        hist = t.history(period="5d")
        result.price = _latest_positive_close(hist)

        result.beta = _validated_beta(info.get("beta"))

        shares = info.get("sharesOutstanding", 0)

        sector = (info.get("sector") or "").lower()
        industry = (info.get("industry") or "").lower()
        if sector in FINANCIAL_SECTORS or any(s in industry for s in FINANCIAL_SECTORS):
            warnings_list.append("Financial sector: FCFE forced via override (Excess Return model recommended)")
        if any(r in industry for r in REIT_INDUSTRIES):
            warnings_list.append("REIT: FCFE forced via override (DDM recommended)")

        result.cost_of_equity = published_valuation_cost_of_equity(
            result.beta,
            ticker,
            market.us_risk_free_rate,
            market.us_erp,
            market.br_country_risk,
        )
        if result.cost_of_equity is None:
            raise ProviderDataUnavailable("Cost of equity is unavailable")
        coe = result.cost_of_equity

        income = t.financials
        bs = t.balance_sheet
        cf = t.cashflow

        _require_stock_valuation_inputs(income, bs, cf)
        try:
            aligned_fcfe_years = aligned_annual_prefix_length(
                {"income": income, "balance sheet": bs, "cash flow": cf},
                maximum=3,
            )
        except FinancialPeriodError as exc:
            raise ProviderDataUnavailable(str(exc)) from exc

        for share_key in ("Diluted Average Shares", "Basic Average Shares"):
            if share_key in income.index:
                diluted = _safe_get(income, share_key)
                if diluted > 0:
                    shares = diluted
                    break
        shares = _finite_positive_shares(shares)
        if shares is None:
            return _unknown_for_invalid_shares(result, warnings_list)

        fcfe_latest, net_income, dep, capex, dwc, nd = calculate_fcfe(income, bs, cf)
        result.net_income = round(net_income, 2)
        if capex == 0:
            warnings_list.append("CapEx is zero — may be missing from yfinance data")

        fcfe_years = [fcfe_latest]
        n_years = aligned_fcfe_years
        for col_idx in range(1, n_years):
            try:
                bs_slice = bs.iloc[:, [col_idx, col_idx + 1]] if bs.shape[1] > col_idx + 1 else bs.iloc[:, [col_idx]]
                f, *_ = calculate_fcfe(income.iloc[:, [col_idx]], bs_slice, cf.iloc[:, [col_idx]])
                fcfe_years.append(f)
            except Exception:
                continue
        if len(fcfe_years) < n_years:
            warnings_list.append(
                f"FCFE normalization used {len(fcfe_years)} of {n_years} available periods because older inputs were incomplete"
            )
        fcfe = sum(fcfe_years) / len(fcfe_years)
        if len(fcfe_years) > 1 and fcfe_latest != 0:
            deviation = abs(fcfe_latest - fcfe) / abs(fcfe_latest)
            if deviation > 0.5:
                warnings_list.append(
                    f"Latest FCFE deviates {deviation:.0%} from {len(fcfe_years)}-year average — using average"
                )
        result.fcfe = round(fcfe, 2)
        fcfe = result.fcfe
        result.fcfe_shares = float(shares)
        shares = result.fcfe_shares

        roic, invested_capital = calculate_roic(income, bs)
        if roic is not None:
            result.roic = round(roic, 4)

        earnings_cagr = calculate_earnings_growth(t)

        retention, roe, fcfe_growth, divs_paid, growth_warns = calculate_growth_params(
            income, bs, cf, earnings_cagr=earnings_cagr, roic=roic
        )
        warnings_list.extend(growth_warns)
        result.roe = round(roe, 4)
        result.fcfe_growth = round(fcfe_growth, 4)
        fcfe_growth = result.fcfe_growth

        if fcfe <= 0:
            warnings_list.append("Negative FCFE — DCF valuation not meaningful")
            result.fair_value = None
            result.signal = "n/a"
        else:
            total_pv = project_and_discount_fcfe(
                fcfe, fcfe_growth, coe, cfg.perpetual_growth_rate, cfg.projection_years
            )
            if total_pv is None:
                warnings_list.append("Terminal value undefined (CoE ≤ perpetual growth)")
                result.fair_value = None
                result.signal = "n/a"
            elif total_pv <= 0:
                warnings_list.append("Negative present value — valuation not meaningful")
                result.fair_value = None
                result.signal = "n/a"
            else:
                intrinsic = total_pv / shares
                base_published = _publish_base_valuation(result, intrinsic, cfg)

                if cfg.scenarios_enabled and base_published:
                    bear_pv, bull_pv = dcf_two_stage_scenarios(
                        fcfe, fcfe_growth, coe, cfg.perpetual_growth_rate, cfg.projection_years
                    )
                    if bear_pv is not None and bear_pv > 0:
                        bear_per_share = bear_pv / shares
                        result.fair_value_bear, result.pfv_bear = _published_fair_value_identity(
                            result.price, bear_per_share
                        )
                    if bull_pv is not None and bull_pv > 0:
                        bull_per_share = bull_pv / shares
                        result.fair_value_bull, result.pfv_bull = _published_fair_value_identity(
                            result.price, bull_per_share
                        )

        if fcfe > 0:
            market_cap = result.price * shares

            result.implied_growth = reverse_dcf(fcfe, coe, market_cap, cfg.perpetual_growth_rate, cfg.projection_years)
            if result.implied_growth is not None:
                result.implied_growth = round(result.implied_growth, 4)
            else:
                warnings_list.append(
                    "Implied growth unavailable — no finite reverse-DCF solution exists in the supported "
                    "−50% to +500% annual-growth range"
                )

            result.implied_coe = reverse_dcf_coe(
                fcfe, fcfe_growth, market_cap, cfg.perpetual_growth_rate, cfg.projection_years
            )
            if result.implied_coe is not None:
                result.implied_coe = round(result.implied_coe, 4)
            else:
                warnings_list.append(
                    "Implied cost of equity unavailable — no finite reverse-DCF solution exists in the "
                    "supported 1% to 50% discount-rate range"
                )

            result.implied_cap_years = reverse_dcf_cap(fcfe, fcfe_growth, coe, market_cap, cfg.perpetual_growth_rate)
            if result.implied_cap_years is not None:
                result.implied_cap_years = round(result.implied_cap_years, 1)
            else:
                warnings_list.append(
                    "Implied CAP unavailable — no 1-to-30-year result matches market capitalization "
                    "within the supported 15% tolerance"
                )

        eps = net_income / shares if shares > 0 else None
        if eps and eps > 0:
            result.pe_ratio = published_finite_value(result.price / eps, 2)
            if result.pe_ratio > 50:
                warnings_list.append(f"High P/E ({result.pe_ratio:.0f})")

        result.pe_history = compute_pe_history(t, result.pe_ratio)
        if result.pe_history is None:
            warnings_list.append(
                "Historical P/E unavailable — fewer than 3 fiscal periods have positive net income, "
                "one consistent weighted-average share basis, and a close within 7 days of period end"
            )

        result.earnings_growth = earnings_cagr
        if result.earnings_growth is not None:
            result.earnings_growth = round(result.earnings_growth, 4)
            if result.pe_ratio and result.pe_ratio > 0 and result.earnings_growth > 0:
                result.peg_ratio = round(result.pe_ratio / (result.earnings_growth * 100), 2)

        annual_div, div_cagr = calculate_dividend_metrics(t)
        if annual_div > 0 and result.price > 0:
            result.dividend_yield = round(annual_div / result.price, 4)
        if div_cagr is not None:
            result.dividend_growth = published_finite_value(div_cagr, 4)

    except Exception as exc:
        _record_safe_row_error(result, "Stock valuation", exc)

    result.warnings = warnings_list
    return result


def _ddm_h_model(
    annual_div: float,
    coe: float,
    g_long: float,
    g_short: float | None,
    projection_years: int,
) -> tuple[float | None, list[str]]:
    """Fuller and Hsia (1984) H-Model DDM with the signed H-premium."""
    warnings: list[str] = []
    g_s = g_short if g_short is not None else g_long
    inputs = (annual_div, coe, g_long, g_s)
    if (
        not all(math.isfinite(value) for value in inputs)
        or annual_div <= 0
        or g_s <= -1
        or g_long <= -1
        or projection_years < 1
    ):
        warnings.append("DDM inputs are non-finite or outside the supported domain")
        return None, warnings
    denom = coe - g_long
    if denom <= 0.005:
        warnings.append("CoE ≤ growth rate — DDM undefined")
        return None, warnings

    gordon_pv = annual_div * (1 + g_long) / denom

    if g_short is None:
        warnings.append("Dividend CAGR unavailable - using Gordon growth without an H-premium")
    if g_s < 0:
        warnings.append(f"Dividend CAGR is negative ({g_s:.1%}) — signed H-premium reduces PV below Gordon")
    if g_s != g_long:
        h = projection_years / 2
        h_premium = annual_div * h * (g_s - g_long) / denom
        pv = gordon_pv + h_premium
    else:
        pv = gordon_pv

    if not math.isfinite(pv):
        warnings.append("DDM result is non-finite")
        return None, warnings
    return pv, warnings


def value_etf(
    ticker: str,
    info: dict | None = None,
    ticker_obj=None,
) -> TickerResult:
    result = TickerResult(ticker=ticker, type="etf", model="none")

    try:
        t = ticker_obj or yf.Ticker(yfinance_provider_ticker(ticker))
        if info is None:
            info = t.info or {}

        result.name = security_name_from_info(info, ticker)
        result.currency = _validated_currency(info.get("currency"))

        hist = t.history(period="5d")
        result.price = _latest_positive_close(hist)
        result.signal = "n/a"
        result.fair_value = None
        result.warnings = ["ETF: passive funds have no intrinsic value independent of holdings. Valuation skipped."]
    except Exception as exc:
        _record_safe_row_error(result, "ETF price", exc)

    return result


def value_financial(
    ticker: str,
    market: MarketData,
    cfg: ValuationConfig,
    info: dict | None = None,
    ticker_obj=None,
) -> TickerResult:
    """Damodaran excess return model (Ch. 21) with CAPM cost of equity."""
    result = TickerResult(ticker=ticker, type="financial", model="excess_return")
    warnings_list: list[str] = []

    try:
        t = ticker_obj or yf.Ticker(yfinance_provider_ticker(ticker))
        if info is None:
            info = t.info or {}

        result.name = security_name_from_info(info, ticker)
        result.currency = _validated_currency(info.get("currency"))
        result.statement_currency = _require_matching_statement_currency(info.get("financialCurrency"), result.currency)

        hist = t.history(period="5d")
        result.price = _latest_positive_close(hist)

        result.beta = _validated_beta(info.get("beta"))

        shares = info.get("sharesOutstanding", 0)

        result.cost_of_equity = published_valuation_cost_of_equity(
            result.beta,
            ticker,
            market.us_risk_free_rate,
            market.us_erp,
            market.br_country_risk,
        )
        if result.cost_of_equity is None:
            raise ProviderDataUnavailable("Cost of equity is unavailable")
        coe = result.cost_of_equity

        income = t.financials
        bs = t.balance_sheet
        cf = t.cashflow
        _require_financial_valuation_inputs(income, bs, cf)
        try:
            aligned_roe_years = aligned_annual_prefix_length(
                {"income": income, "balance sheet": bs},
                maximum=4,
            )
        except FinancialPeriodError as exc:
            raise ProviderDataUnavailable(str(exc)) from exc

        for share_key in ("Diluted Average Shares", "Basic Average Shares"):
            if share_key in income.index:
                diluted = _safe_get(income, share_key)
                if diluted > 0:
                    shares = diluted
                    break
        shares = _finite_positive_shares(shares)
        if shares is None:
            return _unknown_for_invalid_shares(result, warnings_list)

        bve = _safe_get(bs, STOCKHOLDERS_EQUITY_KEY)
        if bve <= 0:
            return _unavailable_result(
                result,
                warnings_list,
                "Financial valuation",
                "Book value of equity unavailable or negative",
            )

        result.book_value_per_share = round(bve / shares, 2)

        goodwill = _safe_get_optional(bs, GOODWILL_KEY)
        intangibles = _safe_get_optional(bs, INTANGIBLE_ASSETS_KEY)
        if goodwill is None or intangibles is None:
            warnings_list.append("Tangible book unavailable because goodwill or intangible assets are missing")
        else:
            tangible_book = bve - goodwill - intangibles
            if tangible_book > 0:
                result.tangible_book_per_share = round(tangible_book / shares, 2)
                result.price_to_tangible_book = round(result.price / (tangible_book / shares), 2)

        n_years = aligned_roe_years
        selected_net_income = complete_finite_alias_row(
            income,
            (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
            offset=0,
            count=n_years,
        )
        roe_values = []
        for col_idx in range(n_years):
            ni_yr = selected_net_income[1][col_idx] if selected_net_income is not None else None
            eq_yr = _finite_row_value(bs, col_idx, STOCKHOLDERS_EQUITY_KEY)
            if ni_yr is not None and eq_yr is not None and eq_yr > 0:
                roe_values.append(ni_yr / eq_yr)

        if len(roe_values) < n_years:
            warnings_list.append(
                f"Normalized ROE used {len(roe_values)} of {n_years} available periods because older inputs were incomplete"
            )

        if not roe_values:
            return _unavailable_result(
                result,
                warnings_list,
                "Financial valuation",
                "Normalized ROE is unavailable because required periods are incomplete",
            )

        normalized_roe = sum(roe_values) / len(roe_values)
        result.normalized_roe = round(normalized_roe, 4)
        normalized_roe = result.normalized_roe
        result.roe = round(roe_values[0], 4)

        ni_latest = _get_common_net_income(income)
        dividends = _safe_get(cf, DIVIDENDS_PAID_KEY) if not cf.empty else 0.0
        if ni_latest > 0:
            payout = abs(dividends) / ni_latest
            retention = max(0.0, min(1.0, 1.0 - payout))
            result.retention_ratio = round(retention, 6)
            retention = result.retention_ratio
        else:
            return _unavailable_result(
                result,
                warnings_list,
                "Financial valuation",
                "Retention ratio unavailable because current net income is non-positive",
            )

        result.excess_return_spread = published_finite_value(normalized_roe - coe, 4)
        if result.excess_return_spread is None:
            raise ProviderDataUnavailable("Excess-return spread is unavailable")
        spread = result.excess_return_spread

        if spread <= 0:
            warnings_list.append(
                f"ROE ({normalized_roe:.1%}) ≤ CoE ({coe:.1%}) — no excess return; value approximates book value"
            )

        stable_roe = coe
        pv_excess = 0.0
        bve_projected = result.book_value_per_share

        for yr in range(1, cfg.projection_years + 1):
            fade = (yr - 1) / max(cfg.projection_years - 1, 1)
            roe_yr = normalized_roe * (1 - fade) + stable_roe * fade
            growth_factor = 1 + roe_yr * retention
            next_bve = bve_projected * growth_factor
            if not math.isfinite(growth_factor) or growth_factor <= 0 or not math.isfinite(next_bve) or next_bve <= 0:
                return _unavailable_result(
                    result,
                    warnings_list,
                    "Financial valuation",
                    "Projected book value becomes non-positive within the explicit forecast horizon",
                )
            excess_return = (roe_yr - coe) * bve_projected
            pv_excess += excess_return / (1 + coe) ** yr
            bve_projected = next_bve

        warnings_list.append("Terminal stable ROE equals CoE; no perpetual excess return is assumed")
        total_value = result.book_value_per_share + pv_excess

        if total_value <= 0:
            warnings_list.append("Negative total value — model not meaningful")
            result.fair_value = None
            result.signal = "n/a"
        else:
            _publish_base_valuation(result, total_value, cfg)

        eps = ni_latest / shares if shares > 0 else None
        if eps and eps > 0:
            result.pe_ratio = published_finite_value(result.price / eps, 2)

        annual_div, _ = calculate_dividend_metrics(t)
        if annual_div > 0 and result.price > 0:
            result.dividend_yield = round(annual_div / result.price, 4)

        if result.book_value_per_share:
            result.price_to_book = round(result.price / result.book_value_per_share, 2)

    except Exception as exc:
        _record_safe_row_error(result, "Financial valuation", exc)

    result.warnings = warnings_list
    return result


def value_reit(
    ticker: str,
    market: MarketData,
    cfg: ValuationConfig,
    info: dict | None = None,
    ticker_obj=None,
) -> TickerResult:
    result = TickerResult(ticker=ticker, type="reit", model="ddm")
    warnings_list: list[str] = []

    try:
        t = ticker_obj or yf.Ticker(yfinance_provider_ticker(ticker))
        if info is None:
            info = t.info or {}

        result.name = security_name_from_info(info, ticker)
        result.currency = _validated_currency(info.get("currency"))
        result.statement_currency = _normalized_statement_currency(info.get("financialCurrency"))
        statements_match_price = result.statement_currency == result.currency
        if not statements_match_price:
            warnings_list.append(
                "Statement-derived REIT diagnostics are unavailable because statement and price currencies do not match"
            )

        hist = t.history(period="5d")
        result.price = _latest_positive_close(hist)

        result.beta = _validated_beta(info.get("beta"))

        is_br = ticker.upper().endswith(".SA")
        result.cost_of_equity = published_valuation_cost_of_equity(
            result.beta,
            ticker,
            market.us_risk_free_rate,
            market.us_erp,
            market.br_country_risk,
        )
        if result.cost_of_equity is None:
            raise ProviderDataUnavailable("Cost of equity is unavailable")
        coe = result.cost_of_equity

        annual_div, div_cagr = calculate_dividend_metrics(t)
        if annual_div <= 0:
            return _unavailable_result(
                result,
                warnings_list,
                "REIT valuation",
                "Annual dividend is unavailable - DDM not applicable",
            )

        result.annual_dividend = annual_div
        annual_div = result.annual_dividend

        if result.price > 0:
            result.dividend_yield = round(annual_div / result.price, 4)

        if div_cagr is not None:
            result.dividend_growth = published_finite_value(div_cagr, 4)
            div_cagr = result.dividend_growth

        g_long = cfg.br_growth_rate if is_br else cfg.perpetual_growth_rate
        pv, ddm_warns = _ddm_h_model(annual_div, coe, g_long, div_cagr, cfg.projection_years)
        warnings_list.extend(ddm_warns)

        if pv is None or pv <= 0:
            result.fair_value = None
            result.signal = "n/a"
        else:
            base_published = _publish_base_valuation(result, pv, cfg)

            if cfg.scenarios_enabled and base_published:
                bear_pv, bull_pv = ddm_h_model_scenarios(annual_div, coe, g_long, div_cagr, cfg.projection_years)
                if bear_pv is not None and bear_pv > 0:
                    result.fair_value_bear, result.pfv_bear = _published_fair_value_identity(result.price, bear_pv)
                if bull_pv is not None and bull_pv > 0:
                    result.fair_value_bull, result.pfv_bull = _published_fair_value_identity(result.price, bull_pv)

        income = t.financials if statements_match_price else pd.DataFrame()
        bs = t.balance_sheet if statements_match_price else pd.DataFrame()
        cf = t.cashflow if statements_match_price else pd.DataFrame()
        ni = None
        dep = None
        shares = None
        if statements_match_price and (income.empty or bs.empty or cf.empty):
            warnings_list.append(
                "NI + D&A proxy unavailable because income, cash-flow, or share-count statements are missing"
            )
        elif statements_match_price:
            try:
                require_aligned_annual_periods(
                    {"income": income, "balance sheet": bs, "cash flow": cf},
                    1,
                )
            except FinancialPeriodError:
                warnings_list.append("NI + D&A proxy unavailable because statement periods are misaligned")
            else:
                ni_row = complete_finite_alias_row(
                    income,
                    (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
                    count=1,
                )
                dep_row = complete_finite_alias_row(
                    cf,
                    (DEPRECIATION_KEY, DEPRECIATION_ALT_KEY),
                    count=1,
                )
                share_values = complete_statement_shares_window(income, bs, count=1)
                if ni_row is None:
                    warnings_list.append("NI + D&A proxy unavailable because fiscal net income is missing")
                elif dep_row is None:
                    warnings_list.append("NI + D&A proxy unavailable because fiscal D&A is missing")
                elif share_values is None or share_values[0] <= 0:
                    warnings_list.append(
                        "NI + D&A proxy unavailable because a positive fiscal share-count basis is missing"
                    )
                else:
                    ni = ni_row[1][0]
                    dep = dep_row[1][0]
                    shares = share_values[0]
        if ni is not None and dep is not None and shares is not None:
            earnings_plus_da = ni + dep
            if earnings_plus_da > 0:
                proxy_ps = earnings_plus_da / shares
                published_proxy = published_positive_value(proxy_ps, 2)
                published_multiple = published_positive_ratio(result.price, published_proxy, 2)
                if published_proxy is None or published_multiple is None:
                    warnings_list.append("NI + D&A proxy is outside the publishable range")
                else:
                    result.earnings_plus_da_per_share = published_proxy
                    result.p_earnings_plus_da = published_multiple
                    result.ffo_per_share = result.earnings_plus_da_per_share
                    result.p_ffo = result.p_earnings_plus_da
                    warnings_list.append("NI + D&A proxy shown; Nareit FFO adjustments are unavailable")
            else:
                warnings_list.append("NI + D&A proxy ≤ 0 — metric unavailable")

        ptb = info.get("priceToBook")
        if statements_match_price and ptb is not None:
            result.price_to_book = round(float(ptb), 2)

    except Exception as exc:
        _record_safe_row_error(result, "REIT valuation", exc)

    result.warnings = warnings_list
    return result


def value_fii(
    ticker: str,
    market: MarketData,
    cfg: ValuationConfig,
    info: dict | None = None,
    ticker_obj=None,
) -> TickerResult:
    result = TickerResult(ticker=ticker, type="fii", model="ddm")
    warnings_list: list[str] = []

    try:
        t = ticker_obj or yf.Ticker(yfinance_provider_ticker(ticker))
        if info is None:
            info = t.info or {}

        result.name = security_name_from_info(info, ticker)
        result.currency = _validated_currency(info.get("currency"))
        result.statement_currency = _normalized_statement_currency(info.get("financialCurrency"))

        hist = t.history(period="5d")
        result.price = _latest_positive_close(hist)

        result.beta = _validated_beta(info.get("beta"))

        is_br = ticker.upper().endswith(".SA")
        result.cost_of_equity = published_valuation_cost_of_equity(
            result.beta,
            ticker,
            market.us_risk_free_rate,
            market.us_erp,
            market.br_country_risk,
        )
        if result.cost_of_equity is None:
            raise ProviderDataUnavailable("Cost of equity is unavailable")
        coe = result.cost_of_equity

        annual_div, dividend_growth = calculate_dividend_metrics(t)
        if annual_div <= 0:
            return _unavailable_result(
                result,
                warnings_list,
                "FII valuation",
                "Annual dividend is unavailable - DDM not applicable",
            )

        result.annual_dividend = annual_div
        annual_div = result.annual_dividend

        if result.price > 0:
            result.dividend_yield = round(annual_div / result.price, 4)

        if dividend_growth is not None:
            result.dividend_growth = published_finite_value(dividend_growth, 4)

        g_l = cfg.br_growth_rate if is_br else cfg.perpetual_growth_rate
        g_s = result.dividend_growth
        pv, ddm_warns = _ddm_h_model(annual_div, coe, g_l, g_s, cfg.projection_years)
        warnings_list.extend(ddm_warns)
        if pv is None or pv <= 0:
            if pv is not None and pv <= 0:
                warnings_list.append("Non-positive H-Model value — DDM valuation not meaningful")
            result.fair_value = None
            result.signal = "n/a"
        else:
            base_published = _publish_base_valuation(result, pv, cfg)

            if cfg.scenarios_enabled and base_published:
                bear_pv, bull_pv = ddm_h_model_scenarios(annual_div, coe, g_l, g_s, cfg.projection_years)
                if bear_pv is not None and bear_pv > 0:
                    result.fair_value_bear, result.pfv_bear = _published_fair_value_identity(result.price, bear_pv)
                if bull_pv is not None and bull_pv > 0:
                    result.fair_value_bull, result.pfv_bull = _published_fair_value_identity(result.price, bull_pv)

        ptb = info.get("priceToBook")
        if result.statement_currency == result.currency and ptb is not None:
            result.price_to_book = round(float(ptb), 2)
        elif ptb is not None:
            warnings_list.append(
                "Statement-derived P/B is unavailable because statement and price currencies do not match"
            )

    except Exception as exc:
        _record_safe_row_error(result, "FII valuation", exc)

    result.warnings = warnings_list
    return result


class ValuationEngine:
    def __init__(
        self,
        data_dir: str = "./data",
        data_source: str = "yfinance",
        provider: MarketDataProvider | None = None,
    ):
        self.data_dir = data_dir
        self._data_source = data_source
        if data_source != BUILT_IN_PROVIDER and (provider is None or provider.provider_id != data_source):
            raise ValueError(f"data_source={data_source!r} requires its configured provider")
        self._provider = provider
        self._resolved_tickers: dict[str, tuple[object, dict, str]] = {}
        self._cancel_check: Callable[[], None] | None = None

    def _check_cancel(self) -> None:
        from server.features.stock_selection.stock_screening import engine_cancel_check

        engine_cancel_check(self)

    def _make_ticker(self, ticker: str):
        from server.features.stock_selection.stock_screening import TickerData

        return TickerData(
            ticker,
            source=self._data_source,
            provider=self._provider,
            include_beta=True,
            cancel_check=self._check_cancel,
        )

    def _resolve_ticker(self, ticker: str):
        self._check_cancel()
        ticker = validated_stock_selection_ticker_identity(ticker, data_source=self._data_source)
        if ticker in self._resolved_tickers:
            return self._resolved_tickers[ticker]

        from server.features.stock_selection.stock_screening import TickerData

        if self._data_source == "sharadar" and is_brazilian_fii_candidate(ticker):
            selected = TickerData(
                ticker,
                source="sharadar",
                provider=self._provider,
                include_beta=True,
                cancel_check=self._check_cancel,
            )
            selected_info = selected.info or {}
            if selected_info and detect_asset_type(ticker, selected_info) == "etf":
                resolved = (selected, selected_info, "etf")
                self._resolved_tickers[ticker] = resolved
                return resolved

            fallback = TickerData(
                ticker,
                source="yfinance",
                include_beta=True,
                cancel_check=self._check_cancel,
            )
            fallback_info = fallback.info or {}
            if not fallback_info:
                raise ProviderDataUnavailable("Provider metadata is unavailable for Brazilian ticker classification")
            fallback_type = detect_asset_type(ticker, fallback_info)
            if fallback_type != "fii" or not is_brazilian_fii_ticker(ticker, fallback_info):
                raise ProviderDataUnavailable(
                    "Selected provider metadata is unavailable for a confirmed non-FII Brazilian ticker"
                )
            resolved = (fallback, fallback_info, fallback_type)
            self._resolved_tickers[ticker] = resolved
            return resolved

        ticker_obj = self._make_ticker(ticker)
        info = ticker_obj.info or {}
        if not info:
            raise ProviderDataUnavailable("Provider metadata is unavailable")
        asset_type = detect_asset_type(ticker, info)
        if is_brazilian_fii_candidate(ticker) and asset_type == "unknown":
            raise ProviderDataUnavailable("Provider metadata is unavailable for Brazilian ticker classification")
        resolved = (ticker_obj, info, asset_type)
        self._resolved_tickers[ticker] = resolved
        return resolved

    def _ordered_work(
        self, tickers: list[str], work: Callable[[str], object]
    ) -> AbstractContextManager[Iterator[tuple[str, object]]]:
        from server.features.stock_selection.stock_screening import ordered_ticker_work

        return ordered_ticker_work(
            tickers,
            work,
            concurrent=lambda ticker: self._data_source == "sharadar" and not is_brazilian_fii_candidate(ticker),
            cancel_check=getattr(self, "_cancel_check", None),
        )

    def run(
        self,
        cfg: ValuationConfig,
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> dict:
        previous_cancel_check = getattr(self, "_cancel_check", None)
        self._cancel_check = cancel_check
        try:
            return self._run(cfg)
        finally:
            self._cancel_check = previous_cancel_check

    def _run(self, cfg: ValuationConfig) -> dict:
        tickers = list(dict.fromkeys(normalize_ticker(t) for t in cfg.tickers))
        overrides = {normalize_ticker(k): v for k, v in cfg.model_overrides.items()}

        route_functions = {
            "stock": value_stock,
            "financial": value_financial,
            "reit": value_reit,
            "fii": value_fii,
            "etf": value_etf,
        }
        override_routes = {
            "fcfe": "stock",
            "ddm": "fii",
            "excess_return": "financial",
        }

        def prepare(ticker: str) -> tuple:
            self._check_cancel()
            ticker_obj = None
            requested_model = overrides.get(ticker, "auto")
            requested_route = override_routes.get(requested_model)
            try:
                ticker_obj, info, asset_type = self._resolve_ticker(ticker)
                self._check_cancel()
                route = "etf" if asset_type == "etf" else requested_route or asset_type
                return ticker, ticker_obj, info, asset_type, route, None
            except StockSelectionAbandoned:
                raise
            except Exception as exc:
                model = requested_model if requested_model != "auto" else "unavailable"
                r = TickerResult(ticker=ticker, type="unknown", model=model)
                _record_safe_row_error(r, "Valuation", exc)
                return ticker, ticker_obj, {}, "unknown", requested_route or "unknown", r

        with self._ordered_work(tickers, prepare) as prepared_tickers:
            prepared = [item for _, item in prepared_tickers]

        market_required = any(route != "etf" and error is None for _, _, _, _, route, error in prepared)
        market = None
        market_error = None
        if market_required:
            try:
                market_kwargs = {
                    "require_brazil": any(
                        ticker.upper().endswith(".SA") and route != "etf" and error is None
                        for ticker, _, _, _, route, error in prepared
                    )
                }
                if self._cancel_check is not None:
                    market_kwargs["cancel_check"] = self._check_cancel
                market = fetch_market_data(self.data_dir, **market_kwargs)
                self._check_cancel()
            except StockSelectionAbandoned:
                raise
            except Exception as exc:
                market_error = exc

        def value(item: tuple) -> TickerResult:
            ticker, ticker_obj, info, asset_type, route, prepared_error = item
            self._check_cancel()
            if prepared_error is not None:
                r = prepared_error
            elif route != "etf" and market is None:
                r = TickerResult(
                    ticker=ticker,
                    type=asset_type,
                    model={
                        "stock": "fcfe",
                        "financial": "excess_return",
                        "reit": "ddm",
                        "fii": "ddm",
                    }.get(route, "unavailable"),
                )
                _record_safe_row_error(
                    r,
                    "Market reference",
                    market_error or ProviderDataUnavailable("Market inputs are unavailable"),
                )
            else:
                try:
                    if route == "etf":
                        r = value_etf(ticker, info=info, ticker_obj=ticker_obj)
                    else:
                        r = route_functions[route](ticker, market, cfg, info=info, ticker_obj=ticker_obj)
                    r.type = asset_type
                    if asset_type != "stock":
                        r.pe_history = None
                except StockSelectionAbandoned:
                    raise
                except Exception as exc:
                    r = TickerResult(ticker=ticker, type=asset_type, model="unavailable")
                    _record_safe_row_error(r, "Valuation", exc)
            if r.error is None and ticker_obj is not None and hasattr(ticker_obj, "provenance"):
                r.data_provenance = ticker_obj.provenance()
                if ticker_obj.source == "sharadar" and not _sharadar_row_provenance_valid(r, ticker):
                    r = TickerResult(ticker=ticker, type=asset_type, model="unavailable")
                    _record_safe_row_error(r, "Valuation", SourceInvalid("source_observations"))
            elif ticker_obj is not None and hasattr(ticker_obj, "forget_yahoo_observations"):
                ticker_obj.forget_yahoo_observations()
            return r

        prepared_by_ticker = {item[0]: item for item in prepared}
        results = []
        with self._ordered_work(tickers, lambda ticker: value(prepared_by_ticker[ticker])) as valued:
            for _, r in valued:
                self._check_cancel()
                result_payload = r.to_dict()
                results.append(result_payload)

        if market is not None:
            market_payload = {
                "status": "observed",
                "us_risk_free_rate": float(market.us_risk_free_rate),
                "us_erp": float(market.us_erp),
                "br_country_risk": float(market.br_country_risk),
                "br_risk_free_rate": round(market.br_risk_free_rate, 4)
                if market.br_risk_free_rate is not None
                else None,
                "fetched_at": market.fetched_at,
                "provenance": market.provenance,
            }
        elif market_required:
            diagnostic_id = uuid.uuid4().hex[:12]
            logger.error(
                "Market reference fetch failed (diagnostic_id=%s, exception_type=%s)",
                diagnostic_id,
                type(market_error).__name__ if market_error is not None else "ProviderDataUnavailable",
            )
            market_payload = {
                "status": "unavailable",
                "diagnostic_id": diagnostic_id,
                "fetched_at": None,
                "provenance": {},
            }
        else:
            market_payload = {
                "status": "not_required",
                "fetched_at": None,
                "provenance": {},
            }

        self._check_cancel()
        return {
            "results": results,
            "market_data": market_payload,
            "source_fetched_at": _oldest_result_source_timestamp(results, market_payload),
            "algorithm_version": SCREENING_ALGORITHM_VERSION,
        }
