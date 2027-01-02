from __future__ import annotations

import copy
import hashlib
import json
import logging
import math
import os
import re
import tempfile
import threading
import uuid
from collections import OrderedDict
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, field, fields, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf
from scipy import stats as sp_stats

from server.features.stock_selection.financial_periods import (
    BASIC_SHARES_KEY,
    ORDINARY_SHARES_KEY,
    FinancialPeriodError,
    annual_report_is_current,
    chronological_observation_periods,
    complete_finite_alias_row,
    complete_statement_shares_window,
    require_aligned_annual_periods,
    statement_periods,
)
from server.features.stock_selection.valuation import (
    DEPRECIATION_ALT_KEY,
    DEPRECIATION_KEY,
    NET_INCOME_KEY,
    OPERATING_INCOME_KEY,
    PROJECTION_YEARS,
    STOCKHOLDERS_EQUITY_KEY,
    TOTAL_CURRENT_ASSETS_KEY,
    TOTAL_CURRENT_LIABILITIES_KEY,
    TOTAL_DEBT_KEY,
    _ddm_h_model,
    _latest_positive_close,
    _normalized_statement_currency,
    _safe_get,
    _sanitize_jsonable,
    _validated_currency,
    calculate_dividend_metrics,
    calculate_roic,
    detect_asset_type,
    is_brazilian_fii_candidate,
    is_brazilian_fii_ticker,
    normalize_ticker,
    provider_asset_identity,
    valid_provider_asset_identity,
)
from server.platform.market_data.provider import (
    BUILT_IN_PROVIDER,
    FundFundamentalsProvider,
    MarketDataFault,
    MarketDataProvider,
    SourceInvalid,
    SourceUnavailable,
)
from server.stock_selection_contract import (
    SCREENING_ALGORITHM_VERSION,
    SCREENING_CACHE_SCHEMA_VERSION,
    SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
    StockSelectionAbandoned,
    expected_fii_source_url,
    fii_observation_sha256,
    is_valid_optional_display_text,
    is_valid_security_name,
    published_finite_value,
    published_positive_average,
    published_positive_ratio,
    published_positive_value,
    security_name_from_info,
    sharadar_source_observation,
    valid_fii_observation,
    valid_sharadar_source_observations,
    validated_optional_display_text,
    validated_stock_selection_ticker_identity,
    yfinance_provider_ticker,
)

_sanitize_jsonable_screening = _sanitize_jsonable

logger = logging.getLogger(__name__)


TOTAL_ASSETS_KEY = "Total Assets"
TOTAL_REVENUE_KEY = "Total Revenue"
GROSS_PROFIT_KEY = "Gross Profit"
OPERATING_CASH_FLOW_KEY = "Operating Cash Flow"
OPERATING_CASH_FLOW_ALT_KEY = "Total Cash From Operating Activities"
DILUTED_SHARES_KEY = "Diluted Average Shares"
FREE_CASH_FLOW_KEY = "Free Cash Flow"
LONG_TERM_DEBT_KEY = "Long Term Debt"
EBITDA_KEY = "EBITDA"
EBIT_KEY = "EBIT"
RECONCILED_DEPRECIATION_KEY = "Reconciled Depreciation"
CASH_AND_EQUIV_KEY = "Cash And Cash Equivalents"
SHORT_TERM_INVESTMENTS_KEY = "Other Short Term Investments"
BASIC_EPS_KEY = "Basic EPS"
DILUTED_EPS_KEY = "Diluted EPS"
NET_INCOME_COMMON_KEY = "Net Income Common Stockholders"


class ScreeningDataUnavailable(RuntimeError):
    pass


def _has_complete_row(frame: pd.DataFrame, label: str, offset: int) -> bool:
    return complete_finite_alias_row(frame, (label,), offset=offset, count=2) is not None


def _missing_row_groups(
    frame: pd.DataFrame,
    groups: tuple[tuple[str, ...], ...],
    offset: int,
) -> list[str]:
    return [
        " or ".join(group) for group in groups if not any(_has_complete_row(frame, label, offset) for label in group)
    ]


def _with_ebitda(income: pd.DataFrame) -> pd.DataFrame:
    if (
        income is None
        or EBITDA_KEY in income.index
        or not {EBIT_KEY, RECONCILED_DEPRECIATION_KEY}.issubset(income.index)
    ):
        return income
    ebitda = income.loc[EBIT_KEY] + income.loc[RECONCILED_DEPRECIATION_KEY]
    return pd.concat([income, ebitda.to_frame(EBITDA_KEY).T])


def _require_score_inputs(asset_type: str, inc: pd.DataFrame, bs: pd.DataFrame, cf: pd.DataFrame, offset: int) -> None:
    required_columns = offset + 2
    frames = {"income": inc, "balance sheet": bs}
    if asset_type in ("stock", "reit", "fii"):
        frames["cash flow"] = cf
    for name, frame in frames.items():
        if frame is None or frame.empty or frame.shape[1] < required_columns:
            raise ScreeningDataUnavailable(f"{name} needs {required_columns} complete annual periods")
    score_frames = {name: frame.iloc[:, offset : offset + 2] for name, frame in frames.items()}
    try:
        for name, frame in frames.items():
            statement_periods(frame, name)
        require_aligned_annual_periods(score_frames, 2)
    except FinancialPeriodError as exc:
        raise ScreeningDataUnavailable(str(exc)) from exc

    if asset_type == "stock":
        missing = {
            "income": _missing_row_groups(
                inc,
                (
                    (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
                    (DILUTED_EPS_KEY, BASIC_EPS_KEY),
                    (TOTAL_REVENUE_KEY,),
                    (GROSS_PROFIT_KEY,),
                    (EBITDA_KEY,),
                ),
                offset,
            ),
            "balance sheet": _missing_row_groups(
                bs,
                (
                    (TOTAL_ASSETS_KEY,),
                    (TOTAL_CURRENT_ASSETS_KEY,),
                    (TOTAL_CURRENT_LIABILITIES_KEY,),
                    (STOCKHOLDERS_EQUITY_KEY,),
                    (LONG_TERM_DEBT_KEY,),
                    (TOTAL_DEBT_KEY,),
                    (CASH_AND_EQUIV_KEY,),
                    (SHORT_TERM_INVESTMENTS_KEY,),
                ),
                offset,
            ),
            "cash flow": _missing_row_groups(
                cf,
                ((OPERATING_CASH_FLOW_KEY, OPERATING_CASH_FLOW_ALT_KEY),),
                offset,
            ),
        }
        if not _has_complete_row(inc, BASIC_SHARES_KEY, offset) and not _has_complete_row(
            bs, ORDINARY_SHARES_KEY, offset
        ):
            missing["shares"] = [f"{BASIC_SHARES_KEY} or {ORDINARY_SHARES_KEY}"]
    elif asset_type == "financial":
        missing = {
            "income": _missing_row_groups(
                inc,
                ((NET_INCOME_COMMON_KEY, NET_INCOME_KEY), (DILUTED_EPS_KEY, BASIC_EPS_KEY)),
                offset,
            ),
            "balance sheet": _missing_row_groups(bs, ((STOCKHOLDERS_EQUITY_KEY,),), offset),
        }
        if not _has_complete_row(inc, BASIC_SHARES_KEY, offset) and not _has_complete_row(
            bs, ORDINARY_SHARES_KEY, offset
        ):
            missing["shares"] = [f"{BASIC_SHARES_KEY} or {ORDINARY_SHARES_KEY}"]
    else:
        missing = {
            "income": _missing_row_groups(inc, ((NET_INCOME_COMMON_KEY, NET_INCOME_KEY),), offset),
            "cash flow": _missing_row_groups(
                cf,
                ((DEPRECIATION_KEY, DEPRECIATION_ALT_KEY),),
                offset,
            ),
        }
        if not _has_complete_row(inc, BASIC_SHARES_KEY, offset) and not _has_complete_row(
            bs, ORDINARY_SHARES_KEY, offset
        ):
            missing["shares"] = [f"{BASIC_SHARES_KEY} or {ORDINARY_SHARES_KEY}"]

    details = [f"{name}: {', '.join(rows)}" for name, rows in missing.items() if rows]
    if details:
        raise ScreeningDataUnavailable("missing required statement fields (" + "; ".join(details) + ")")


CURRENT_RATIO_THRESH = 1.2
GROSS_MARGIN_THRESH = 0.20
NET_DEBT_EBITDA_THRESH = 1.0

CACHE_DIR = "cache/screening"
SCREENING_CACHE_TTL_HOURS = 24
DEFAULT_SMA_PERIODS = 3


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


def _get_alias_window(
    frame: pd.DataFrame,
    labels: tuple[str, ...],
    *,
    offset: int,
    count: int,
    description: str,
) -> tuple[float, ...]:
    selected = complete_finite_alias_row(frame, labels, offset=offset, count=count)
    if selected is None:
        raise ScreeningDataUnavailable(f"{description} is unavailable for the complete period window")
    return selected[1]


def _get_optional_value(frame: pd.DataFrame, col: int, *keys: str) -> float | None:
    for key in keys:
        value = _safe_get_optional(frame, key, col)
        if value is not None and np.isfinite(value):
            return value
    return None


def _validated_optional_provider_number(value: object, description: str) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ScreeningDataUnavailable(f"{description} is malformed")
    number = float(value)
    if not math.isfinite(number):
        raise ScreeningDataUnavailable(f"{description} is non-finite")
    return number


def _get_statement_shares_window(
    income: pd.DataFrame,
    balance_sheet: pd.DataFrame,
    *,
    offset: int,
    count: int,
) -> tuple[float, ...]:
    values = complete_statement_shares_window(
        income,
        balance_sheet,
        offset=offset,
        count=count,
    )
    if values is not None:
        return values
    raise ScreeningDataUnavailable("Share count is unavailable for the complete period window")


MIN_STATEMENT_MOMENTUM_PERIODS = 3


def _has_consecutive_annual_columns(*frames: pd.DataFrame, count: int) -> bool:
    if not frames:
        return False
    if count < MIN_STATEMENT_MOMENTUM_PERIODS or any(frame.shape[1] < count for frame in frames):
        return False
    try:
        require_aligned_annual_periods(
            {f"statement {index + 1}": frame for index, frame in enumerate(frames)},
            count,
        )
    except FinancialPeriodError:
        return False
    return True


def _get_net_income_value(income: pd.DataFrame, col: int = 0) -> float:
    return _get_alias_window(
        income,
        (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
        offset=col,
        count=1,
        description="Net income",
    )[0]


@dataclass
class NonFinancialFScore:
    roa_positive: int = 0
    cfo_positive: int = 0
    delta_roa_positive: int = 0
    accruals_quality: int = 0
    delta_leverage_neg: int = 0
    current_ratio_above_thresh: int = 0
    delta_current_ratio_pos: int = 0
    no_dilution: int = 0
    net_debt_ebitda_ok: int = 0
    gross_margin_above_thresh: int = 0
    delta_gross_margin_pos: int = 0
    delta_asset_turnover_pos: int = 0
    equity_positive: int = 0
    delta_equity_pos: int = 0
    eps_positive: int = 0
    delta_eps_pos: int = 0
    net_income_positive: int = 0
    delta_net_income_pos: int = 0

    @property
    def score(self) -> int:
        return sum(getattr(self, f.name) for f in fields(self))

    @property
    def max_score(self) -> int:
        return 18


@dataclass
class FinancialFScore:
    roe_positive: int = 0
    delta_roe_pos: int = 0
    no_dilution: int = 0
    equity_positive: int = 0
    delta_equity_pos: int = 0
    eps_positive: int = 0
    delta_eps_pos: int = 0
    net_income_positive: int = 0
    delta_net_income_pos: int = 0

    @property
    def score(self) -> int:
        return sum(getattr(self, f.name) for f in fields(self))

    @property
    def max_score(self) -> int:
        return 9


def compute_fscore_nonfinancial(ticker_obj, info: dict | None = None, period_offset: int = 0) -> NonFinancialFScore:
    """Extended Piotroski (2000) F-Score for non-financial companies: 18 criteria."""
    bd = NonFinancialFScore()

    try:
        inc = _with_ebitda(ticker_obj.financials)
        bs = ticker_obj.balance_sheet
        cf = ticker_obj.cashflow
    except MarketDataFault:
        raise
    except Exception as exc:
        raise ScreeningDataUnavailable(f"statement provider failed ({type(exc).__name__})") from exc

    _require_score_inputs("stock", inc, bs, cf, period_offset)

    c = period_offset
    p = period_offset + 1

    ni_curr, ni_prev = _get_alias_window(
        inc,
        (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
        offset=c,
        count=2,
        description="Net income",
    )
    epsdil_curr, epsdil_prev = _get_alias_window(
        inc,
        (DILUTED_EPS_KEY, BASIC_EPS_KEY),
        offset=c,
        count=2,
        description="EPS",
    )
    shares_curr, shares_prev = _get_statement_shares_window(inc, bs, offset=c, count=2)
    cfo_curr, _ = _get_alias_window(
        cf,
        (OPERATING_CASH_FLOW_KEY, OPERATING_CASH_FLOW_ALT_KEY),
        offset=c,
        count=2,
        description="Operating cash flow",
    )

    ta_curr = _safe_get(bs, TOTAL_ASSETS_KEY, c)
    revenue_curr = _safe_get(inc, TOTAL_REVENUE_KEY, c)
    gp_curr = _safe_get(inc, GROSS_PROFIT_KEY, c)
    ca_curr = _safe_get(bs, TOTAL_CURRENT_ASSETS_KEY, c)
    cl_curr = _safe_get(bs, TOTAL_CURRENT_LIABILITIES_KEY, c)
    equity_curr = _safe_get(bs, STOCKHOLDERS_EQUITY_KEY, c)
    debtnc_curr = _safe_get(bs, LONG_TERM_DEBT_KEY, c)

    total_debt_curr = _safe_get(bs, TOTAL_DEBT_KEY, c)
    cash_curr = _safe_get(bs, CASH_AND_EQUIV_KEY, c)
    sti_curr = _safe_get(bs, SHORT_TERM_INVESTMENTS_KEY, c)
    ebitda_curr = _safe_get(inc, EBITDA_KEY, c)
    net_debt_curr = total_debt_curr - (cash_curr + sti_curr)

    roa_curr = ni_curr / ta_curr if ta_curr != 0 else None

    gm_curr = gp_curr / revenue_curr if revenue_curr != 0 else None
    at_curr = revenue_curr / ta_curr if ta_curr != 0 else None
    cr_curr = ca_curr / cl_curr if cl_curr != 0 else None
    lev_curr = debtnc_curr / ta_curr if ta_curr != 0 else None

    ta_prev = _safe_get(bs, TOTAL_ASSETS_KEY, p)
    equity_prev = _safe_get(bs, STOCKHOLDERS_EQUITY_KEY, p)
    debtnc_prev = _safe_get(bs, LONG_TERM_DEBT_KEY, p)
    revenue_prev = _safe_get(inc, TOTAL_REVENUE_KEY, p)
    gp_prev = _safe_get(inc, GROSS_PROFIT_KEY, p)
    ca_prev = _safe_get(bs, TOTAL_CURRENT_ASSETS_KEY, p)
    cl_prev = _safe_get(bs, TOTAL_CURRENT_LIABILITIES_KEY, p)

    roa_prev = ni_prev / ta_prev if ta_prev != 0 else None
    gm_prev = gp_prev / revenue_prev if revenue_prev != 0 else None
    at_prev = revenue_prev / ta_prev if ta_prev != 0 else None
    cr_prev = ca_prev / cl_prev if cl_prev != 0 else None
    lev_prev = debtnc_prev / ta_prev if ta_prev != 0 else None

    if roa_curr is not None and roa_curr > 0:
        bd.roa_positive = 1

    if cfo_curr > 0:
        bd.cfo_positive = 1

    if roa_curr is not None and roa_prev is not None and (roa_curr - roa_prev) > 0:
        bd.delta_roa_positive = 1

    accruals = cfo_curr / ta_curr - roa_curr if ta_curr != 0 and roa_curr is not None else None
    if accruals is not None and accruals > 0:
        bd.accruals_quality = 1

    if lev_curr is not None and lev_prev is not None and (lev_curr - lev_prev) < 0:
        bd.delta_leverage_neg = 1

    if cr_curr is not None and cr_prev is not None and (cr_curr - cr_prev) > 0:
        bd.delta_current_ratio_pos = 1

    if shares_curr > 0 and shares_prev > 0 and (shares_curr - shares_prev) <= 0:
        bd.no_dilution = 1

    if cr_curr is not None and cr_curr > CURRENT_RATIO_THRESH:
        bd.current_ratio_above_thresh = 1

    if ebitda_curr > 0:
        nde = net_debt_curr / ebitda_curr
        if nde <= NET_DEBT_EBITDA_THRESH:
            bd.net_debt_ebitda_ok = 1
    elif net_debt_curr <= 0:
        bd.net_debt_ebitda_ok = 1

    if gm_curr is not None and gm_curr > GROSS_MARGIN_THRESH:
        bd.gross_margin_above_thresh = 1

    if gm_curr is not None and gm_prev is not None and (gm_curr - gm_prev) > 0:
        bd.delta_gross_margin_pos = 1

    if at_curr is not None and at_prev is not None and (at_curr - at_prev) > 0:
        bd.delta_asset_turnover_pos = 1

    if equity_curr > 0:
        bd.equity_positive = 1

    if epsdil_curr > 0:
        bd.eps_positive = 1

    if ni_curr > 0:
        bd.net_income_positive = 1

    if (equity_curr - equity_prev) > 0:
        bd.delta_equity_pos = 1

    if (epsdil_curr - epsdil_prev) > 0:
        bd.delta_eps_pos = 1

    if (ni_curr - ni_prev) > 0:
        bd.delta_net_income_pos = 1

    return bd


def compute_fscore_financial(ticker_obj, info: dict | None = None, period_offset: int = 0) -> FinancialFScore:
    """Piotroski (2000) F-Score adapted to financial institutions: nine ROE criteria."""
    bd = FinancialFScore()

    try:
        inc = ticker_obj.financials
        bs = ticker_obj.balance_sheet
    except MarketDataFault:
        raise
    except Exception as exc:
        raise ScreeningDataUnavailable(f"statement provider failed ({type(exc).__name__})") from exc

    _require_score_inputs("financial", inc, bs, pd.DataFrame(), period_offset)

    c = period_offset
    p = period_offset + 1

    ni_curr, ni_prev = _get_alias_window(
        inc,
        (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
        offset=c,
        count=2,
        description="Net income",
    )
    epsdil_curr, epsdil_prev = _get_alias_window(
        inc,
        (DILUTED_EPS_KEY, BASIC_EPS_KEY),
        offset=c,
        count=2,
        description="EPS",
    )
    shares_curr, shares_prev = _get_statement_shares_window(inc, bs, offset=c, count=2)

    equity_curr = _safe_get(bs, STOCKHOLDERS_EQUITY_KEY, c)
    roe_curr = ni_curr / equity_curr if equity_curr > 0 else None

    equity_prev = _safe_get(bs, STOCKHOLDERS_EQUITY_KEY, p)
    roe_prev = ni_prev / equity_prev if equity_prev > 0 else None

    if roe_curr is not None and roe_curr > 0:
        bd.roe_positive = 1

    if roe_curr is not None and roe_prev is not None and (roe_curr - roe_prev) > 0:
        bd.delta_roe_pos = 1

    if shares_curr > 0 and shares_prev > 0 and (shares_curr - shares_prev) <= 0:
        bd.no_dilution = 1

    if equity_curr > 0:
        bd.equity_positive = 1

    if (equity_curr - equity_prev) > 0:
        bd.delta_equity_pos = 1

    if epsdil_curr > 0:
        bd.eps_positive = 1

    if (epsdil_curr - epsdil_prev) > 0:
        bd.delta_eps_pos = 1

    if ni_curr > 0:
        bd.net_income_positive = 1

    if (ni_curr - ni_prev) > 0:
        bd.delta_net_income_pos = 1

    return bd


def compute_momentum_score(values: np.ndarray) -> float | None:
    if values is None or len(values) < 3:
        return None

    x = np.arange(len(values))
    vals = np.array(values, dtype=float)
    if not np.isfinite(vals).all() or (vals <= 0).any():
        return None
    log_vals = np.log(vals)

    try:
        slope, _, r_value, _, _ = sp_stats.linregress(x, log_vals)
        if not np.isfinite(slope) or not np.isfinite(r_value):
            return None
        slope = slope * 100
        return round(slope * (r_value**2), 4)
    except Exception:
        return None


def _get_eps_momentum(ticker_obj, *, periods: int) -> float | None:
    try:
        inc = ticker_obj.financials
        if inc is None or inc.empty:
            return None
        if not _has_consecutive_annual_columns(inc, count=periods):
            return None
        eps_values = _get_alias_window(
            inc,
            (DILUTED_EPS_KEY, BASIC_EPS_KEY),
            offset=0,
            count=periods,
            description="EPS",
        )
        return compute_momentum_score(np.array(tuple(reversed(eps_values))))
    except MarketDataFault:
        raise
    except Exception:
        return None


def _get_eps_growth(ticker_obj) -> float | None:
    try:
        inc = ticker_obj.financials
        if inc is None or inc.empty or inc.shape[1] < 2:
            return None
        require_aligned_annual_periods({"income": inc}, 2)
        eps_curr, eps_prev = _get_alias_window(
            inc,
            (DILUTED_EPS_KEY, BASIC_EPS_KEY),
            offset=0,
            count=2,
            description="EPS",
        )
        if eps_prev > 0 and eps_curr > 0:
            return round((eps_curr - eps_prev) / eps_prev, 4)
        return None
    except MarketDataFault:
        raise
    except Exception:
        return None


def _get_ffo_momentum(ticker_obj, *, periods: int) -> float | None:
    try:
        inc = ticker_obj.financials
        bs = ticker_obj.balance_sheet
        cf = ticker_obj.cashflow
        if inc is None or inc.empty or bs is None or bs.empty or cf is None or cf.empty:
            return None
        if not _has_consecutive_annual_columns(
            inc,
            bs,
            cf,
            count=periods,
        ):
            return None
        ffo_values = _get_earnings_plus_da_window(ticker_obj, count=periods)
        return compute_momentum_score(np.array(tuple(reversed(ffo_values))))
    except MarketDataFault:
        raise
    except Exception:
        return None


def _get_earnings_plus_da_window(ticker_obj, *, count: int) -> tuple[float, ...]:
    inc = ticker_obj.financials
    bs = ticker_obj.balance_sheet
    cf = ticker_obj.cashflow
    if (
        inc is None
        or inc.empty
        or bs is None
        or bs.empty
        or cf is None
        or cf.empty
        or min(inc.shape[1], bs.shape[1], cf.shape[1]) < count
    ):
        raise ScreeningDataUnavailable("NI+D&A proxy statements are unavailable")
    try:
        require_aligned_annual_periods({"income": inc, "balance sheet": bs, "cash flow": cf}, count)
    except FinancialPeriodError as exc:
        raise ScreeningDataUnavailable(str(exc)) from exc
    net_income_values = _get_alias_window(
        inc,
        (NET_INCOME_COMMON_KEY, NET_INCOME_KEY),
        offset=0,
        count=count,
        description="Net income",
    )
    da_values = _get_alias_window(
        cf,
        (DEPRECIATION_KEY, DEPRECIATION_ALT_KEY),
        offset=0,
        count=count,
        description="Depreciation and amortization",
    )
    share_values = _get_statement_shares_window(inc, bs, offset=0, count=count)
    values = []
    for net_income, da, shares in zip(net_income_values, da_values, share_values, strict=True):
        if shares <= 0:
            raise ScreeningDataUnavailable("NI+D&A proxy share count is unavailable")
        value = (net_income + da) / shares
        if not math.isfinite(value):
            raise ScreeningDataUnavailable("NI+D&A proxy is non-finite")
        values.append(value)
    return tuple(values)


def _monthly_calendar_periods(values: object) -> pd.PeriodIndex:
    timestamps = pd.DatetimeIndex(values)
    wall_clock = timestamps.tz_localize(None) if timestamps.tz is not None else timestamps
    return wall_clock.to_period("M")


def _completed_monthly_history(history: pd.DataFrame) -> pd.DataFrame:
    if history is None or history.empty:
        return history
    timestamps = pd.DatetimeIndex(history.index)
    chronological_observation_periods(timestamps, "Monthly price history")
    current_timezone = timestamps.tz if timestamps.tz is not None else "UTC"
    current_month = pd.Timestamp.now(tz=current_timezone).tz_localize(None).to_period("M")
    periods = _monthly_calendar_periods(timestamps)
    if (periods > current_month).any():
        raise FinancialPeriodError("Monthly price history contains a future calendar month")
    return history.loc[periods < current_month]


def _get_price_momentum(ticker_obj, *, years: int) -> float | None:
    try:
        if isinstance(years, bool) or not isinstance(years, int) or years < 1:
            return None
        hist = ticker_obj.history(period=f"{years}y", interval="1mo")
        if hist is None or hist.empty or "Adj Close" not in hist.columns:
            return None
        hist = _completed_monthly_history(hist)
        if hist.empty:
            return None
        try:
            chronological_observation_periods(hist.index, "Monthly price history")
        except FinancialPeriodError:
            return None
        required_months = years * 12
        monthly = pd.to_numeric(hist["Adj Close"], errors="coerce").tail(required_months)
        periods = _monthly_calendar_periods(monthly.index)
        if periods.has_duplicates or len(monthly) != required_months:
            return None
        ordinals = periods.astype("int64").to_numpy()
        values = monthly.to_numpy(dtype=float)
        if not np.isfinite(values).all() or (values <= 0).any() or not np.all(np.diff(ordinals) == 1):
            return None
        return compute_momentum_score(values)
    except MarketDataFault:
        raise
    except Exception:
        return None


_FSCORE_FUNCS = {
    "stock": compute_fscore_nonfinancial,
    "financial": compute_fscore_financial,
}


def compute_fscore_sma(
    ticker_obj,
    asset_type: str,
    info: dict | None = None,
    sma_periods: int | None = None,
) -> tuple[float | None, list[int], str | None]:
    func = _FSCORE_FUNCS.get(asset_type)
    if func is None:
        return None, [], None

    try:
        inc = ticker_obj.financials
        bs = ticker_obj.balance_sheet
    except MarketDataFault:
        raise
    except Exception:
        return None, [], None

    if inc is None or inc.empty or bs is None or bs.empty:
        return None, [], None

    min_cols = min(inc.shape[1], bs.shape[1])
    if asset_type == "stock":
        try:
            cf = ticker_obj.cashflow
            min_cols = min(min_cols, cf.shape[1]) if cf is not None and not cf.empty else 0
        except MarketDataFault:
            raise
        except Exception:
            min_cols = 0

    max_offset = min_cols - 2
    if max_offset < 0:
        return None, [], None

    available_periods = max_offset + 1
    requested_periods = available_periods if sma_periods is None else sma_periods
    if requested_periods < 1:
        return None, [], None
    if available_periods < requested_periods:
        return (
            None,
            [],
            f"F-SMA unavailable: only {available_periods} of {requested_periods} requested period pairs available",
        )

    scores = []
    for offset in range(requested_periods):
        try:
            bd = func(ticker_obj, info, period_offset=offset)
            scores.append(bd.score)
        except ScreeningDataUnavailable:
            continue

    if len(scores) != requested_periods:
        return (
            None,
            [],
            f"F-SMA unavailable: only {len(scores)} of {requested_periods} requested period pairs were complete",
        )

    sma = round(sum(scores) / len(scores), 2)
    return sma, scores, None


@dataclass
class FIIMarketParams:
    """Damodaran additive CoE inputs: CoE = US_Rf + beta * US_ERP + CRP."""

    us_rf: float | None = None
    us_erp: float | None = None
    selic: float | None = None
    erp: float | None = None
    beta_re: float | None = None
    perpetual_growth: float = 0.05
    fetched_at: str = ""

    coe_10y: float | None = None
    coe_5y: float | None = None
    coe_damo: float | None = None
    provenance: dict = field(default_factory=dict)

    def _additive_coe(self) -> float | None:
        values = (self.us_rf, self.us_erp, self.erp, self.beta_re)
        if any(value is None for value in values):
            return None
        if not all(np.isfinite(float(value)) for value in values):
            return None
        return float(self.us_rf) + float(self.beta_re) * float(self.us_erp) + float(self.erp)

    def get_coe_10y(self) -> float | None:
        return self.coe_10y

    def get_coe_5y(self) -> float | None:
        return self.coe_5y

    def get_coe_damo(self) -> float | None:
        return self.coe_damo if self.coe_damo is not None else self._additive_coe()

    def has_user_beta_override(self) -> bool:
        evidence = self.provenance.get("beta_re")
        return isinstance(evidence, dict) and evidence.get("status") == "user_override"

    def to_dict(self) -> dict:
        return {
            "us_rf": self.us_rf,
            "us_erp": self.us_erp,
            "selic": self.selic,
            "erp": self.erp,
            "beta_re": self.beta_re,
            "perpetual_growth": self.perpetual_growth,
            "fetched_at": self.fetched_at,
            "coe_10y": self.get_coe_10y(),
            "coe_5y": self.get_coe_5y(),
            "coe_damo": self.get_coe_damo(),
            "provenance": self.provenance,
        }

    def cache_identity(self) -> dict:
        values = self.to_dict()
        values["provenance"] = {
            key: {
                "source": entry.get("source"),
                "status": entry.get("status"),
            }
            for key, entry in sorted(self.provenance.items())
            if isinstance(entry, dict)
        }
        return values


def compute_fii_pvs(
    price: float | None,
    annual_dividend: float | None,
    params: FIIMarketParams | None = None,
    *,
    beta: float | None = None,
    dividend_growth: float | None = None,
    projection_years: int = PROJECTION_YEARS,
) -> dict:
    """Fuller and Hsia (1984) H-Model DDM present value of a Brazilian FII."""
    result = {}
    if price is None or annual_dividend is None:
        return result
    try:
        price = float(price)
        annual_dividend = float(annual_dividend)
        perpetual_growth = float(params.perpetual_growth) if params is not None else float("nan")
    except (TypeError, ValueError):
        raise ScreeningDataUnavailable("FII valuation inputs are malformed") from None
    if not np.isfinite(price) or not np.isfinite(annual_dividend):
        raise ScreeningDataUnavailable("FII valuation inputs are non-finite")
    if price <= 0 or annual_dividend <= 0:
        return result
    if params is None:
        raise ScreeningDataUnavailable("FII market parameters are unavailable")
    if (
        not np.isfinite(perpetual_growth)
        or perpetual_growth <= -1
        or not isinstance(projection_years, int)
        or isinstance(projection_years, bool)
        or not 1 <= projection_years <= 50
    ):
        raise ScreeningDataUnavailable("FII H-Model parameters are outside the supported range")

    published_growth = None
    if dividend_growth is not None:
        try:
            dividend_growth = float(dividend_growth)
        except (TypeError, ValueError):
            raise ScreeningDataUnavailable("FII dividend growth is malformed") from None
        if not np.isfinite(dividend_growth) or dividend_growth <= -1:
            raise ScreeningDataUnavailable("FII dividend growth is outside the supported range")
        published_growth = published_finite_value(dividend_growth, 4)

    result.update(
        {
            "annual_dividend": annual_dividend,
            "dividend_growth": published_growth,
            "perpetual_growth": perpetual_growth,
            "projection_years": projection_years,
        }
    )
    if beta is not None and not params.has_user_beta_override():
        if isinstance(beta, bool):
            raise ScreeningDataUnavailable("FII beta is malformed")
        try:
            beta_float = float(beta)
        except (TypeError, ValueError):
            beta_float = float("nan")
        if np.isfinite(beta_float) and -5 <= beta_float <= 10:
            params = replace(params, beta_re=beta_float)
            result["beta"] = beta_float
        else:
            raise ScreeningDataUnavailable("FII beta is outside the supported range")
    elif params.beta_re is not None:
        if isinstance(params.beta_re, bool):
            raise ScreeningDataUnavailable("FII beta is malformed")
        beta_float = float(params.beta_re)
        if not np.isfinite(beta_float) or beta_float < -5 or beta_float > 10:
            raise ScreeningDataUnavailable("FII beta is outside the supported range")
        result["beta"] = beta_float

    for suffix, coe in [
        ("10y", params.get_coe_10y()),
        ("5y", params.get_coe_5y()),
        ("damo", params.get_coe_damo()),
    ]:
        if coe is None or not np.isfinite(float(coe)):
            continue
        published_coe = published_finite_value(float(coe), 6)
        if published_coe is None:
            continue
        result[f"coe_{suffix}"] = published_coe
        pv, _ = _ddm_h_model(
            annual_dividend,
            published_coe,
            perpetual_growth,
            published_growth,
            projection_years,
        )
        pv = published_positive_value(pv, 2)
        result[f"pv_{suffix}"] = pv
        if pv is not None:
            result[f"p_pv_{suffix}"] = published_positive_ratio(price, pv, 4)

    p_pvs = [result.get(f"p_pv_{s}") for s in ("10y", "5y", "damo")]
    valid = [v for v in p_pvs if v is not None]
    if valid:
        result["avg_p_pv"] = published_positive_average(valid, 4)

    return result


def fetch_fii_market_params(
    data_dir: str = "./data",
    *,
    cancel_check: Callable[[], None] | None = None,
) -> FIIMarketParams:
    from server.features.stock_selection.valuation import (
        BCB_SELIC_URL,
        CTRY_PREM_URL,
        ERP_URL,
        SourcedFloat,
        artifact_sha256,
        cached_artifact_fetched_at,
        fetch_br_country_risk,
        fetch_br_risk_free_rate,
        fetch_us_erp,
        fetch_us_risk_free_rate,
        provenance_observation_sha256,
    )

    check = cancel_check or (lambda: None)
    check()
    us_rf_observation = fetch_us_risk_free_rate()
    check()
    us_rf = float(us_rf_observation)
    us_erp_observation = fetch_us_erp(data_dir)
    check()
    br_crp_observation = fetch_br_country_risk(data_dir)
    check()
    us_erp = float(us_erp_observation)
    br_crp = float(br_crp_observation)
    retrieved_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    erp_path = Path(data_dir) / "cache" / "damodaran" / "erp_by_month.xlsx"
    crp_path = Path(data_dir) / "cache" / "damodaran" / "country_premiums.xlsx"
    erp_fetched_at = (
        us_erp_observation.source_fetched_at
        if isinstance(us_erp_observation, SourcedFloat)
        else cached_artifact_fetched_at(erp_path, retrieved_at)
    )
    crp_fetched_at = (
        br_crp_observation.source_fetched_at
        if isinstance(br_crp_observation, SourcedFloat)
        else cached_artifact_fetched_at(crp_path, retrieved_at)
    )
    erp_sha256 = (
        us_erp_observation.sha256 if isinstance(us_erp_observation, SourcedFloat) else artifact_sha256(erp_path)
    )
    crp_sha256 = (
        br_crp_observation.sha256 if isinstance(br_crp_observation, SourcedFloat) else artifact_sha256(crp_path)
    )
    us_rf_fetched_at = (
        us_rf_observation.source_fetched_at if isinstance(us_rf_observation, SourcedFloat) else retrieved_at
    )
    fetched_at = min(
        (us_rf_fetched_at, erp_fetched_at, crp_fetched_at),
        key=lambda value: datetime.fromisoformat(value),
    )
    try:
        selic_observation = fetch_br_risk_free_rate()
        check()
        selic = float(selic_observation)
        selic_status = "observed"
    except StockSelectionAbandoned:
        raise
    except Exception:
        selic_observation = None
        selic = None
        selic_status = "unavailable"
    check()
    return FIIMarketParams(
        us_rf=us_rf,
        us_erp=us_erp,
        selic=selic,
        erp=br_crp,
        fetched_at=fetched_at,
        provenance={
            "us_rf": {
                "status": "observed",
                "source": "yfinance:^TNX",
                "retrieved_at": retrieved_at,
                "source_fetched_at": us_rf_fetched_at,
                "observation_as_of": (
                    us_rf_observation.observation_as_of if isinstance(us_rf_observation, SourcedFloat) else None
                ),
                "sha256": (
                    us_rf_observation.sha256
                    if isinstance(us_rf_observation, SourcedFloat)
                    else provenance_observation_sha256("yfinance:^TNX", us_rf)
                ),
            },
            "us_erp": {
                "status": "observed",
                "source": ERP_URL,
                "retrieved_at": retrieved_at,
                "source_fetched_at": erp_fetched_at,
                "sha256": erp_sha256,
            },
            "erp": {
                "status": "observed",
                "source": CTRY_PREM_URL,
                "retrieved_at": retrieved_at,
                "source_fetched_at": crp_fetched_at,
                "sha256": crp_sha256,
            },
            "selic": {
                "status": selic_status,
                "source": BCB_SELIC_URL,
                "retrieved_at": retrieved_at,
                "source_fetched_at": (
                    selic_observation.source_fetched_at
                    if isinstance(selic_observation, SourcedFloat)
                    else retrieved_at
                    if selic_status == "observed"
                    else None
                ),
                "observation_as_of": (
                    selic_observation.observation_as_of if isinstance(selic_observation, SourcedFloat) else None
                ),
                "sha256": (
                    selic_observation.sha256
                    if isinstance(selic_observation, SourcedFloat)
                    else provenance_observation_sha256(BCB_SELIC_URL, selic)
                    if selic_status == "observed"
                    else None
                ),
            },
        },
    )


@dataclass
class QualityResult:
    ticker: str = ""
    name: str = ""
    type: str = "stock"
    currency: str | None = None
    statement_currency: str | None = None
    price: float | None = None

    f_score: int | None = None
    f_score_max: int | None = None
    f_breakdown: dict | None = None
    f_score_sma: float | None = None

    eps_momentum: float | None = None
    price_momentum: float | None = None

    ffo_per_share: float | None = None
    ffo_momentum: float | None = None
    earnings_plus_da_per_share: float | None = None
    earnings_plus_da_momentum: float | None = None

    sector: str | None = None
    market_cap: float | None = None
    pe_ratio: float | None = None
    peg_ratio: float | None = None

    roe: float | None = None
    roic: float | None = None
    debt_to_equity: float | None = None
    current_ratio: float | None = None
    revenue_growth_yoy: float | None = None
    revenue_growth_3y_cagr: float | None = None
    gross_margin: float | None = None
    operating_margin: float | None = None
    net_margin: float | None = None
    gross_margin_trend: float | None = None
    operating_margin_trend: float | None = None
    free_cash_flow_yield: float | None = None

    valor_patrimonial: float | None = None
    segmento: str | None = None
    gestor: str | None = None
    dy_12m: float | None = None

    annual_dividend: float | None = None
    dividend_growth: float | None = None
    perpetual_growth: float | None = None
    projection_years: int | None = None
    beta: float | None = None
    coe_10y: float | None = None
    coe_5y: float | None = None
    coe_damo: float | None = None
    pv_10y: float | None = None
    pv_5y: float | None = None
    pv_damo: float | None = None
    p_pv_10y: float | None = None
    p_pv_5y: float | None = None
    p_pv_damo: float | None = None
    avg_p_pv: float | None = None

    quality_score: float | None = None

    cached_at: str | None = None
    cache_identity: dict | None = None
    data_provenance: dict | None = None

    warnings: list[str] = field(default_factory=list)
    error: str | None = None
    diagnostic_id: str | None = None

    def to_dict(self) -> dict:
        return _sanitize_jsonable_screening({k: v for k, v in self.__dict__.items()})


_QUALITY_NUMERIC_FIELDS = {
    "price",
    "f_score",
    "f_score_max",
    "f_score_sma",
    "eps_momentum",
    "price_momentum",
    "ffo_per_share",
    "ffo_momentum",
    "earnings_plus_da_per_share",
    "earnings_plus_da_momentum",
    "market_cap",
    "pe_ratio",
    "peg_ratio",
    "roe",
    "roic",
    "debt_to_equity",
    "current_ratio",
    "revenue_growth_yoy",
    "revenue_growth_3y_cagr",
    "gross_margin",
    "operating_margin",
    "net_margin",
    "gross_margin_trend",
    "operating_margin_trend",
    "free_cash_flow_yield",
    "valor_patrimonial",
    "dy_12m",
    "annual_dividend",
    "dividend_growth",
    "perpetual_growth",
    "projection_years",
    "beta",
    "coe_10y",
    "coe_5y",
    "coe_damo",
    "pv_10y",
    "pv_5y",
    "pv_damo",
    "p_pv_10y",
    "p_pv_5y",
    "p_pv_damo",
    "avg_p_pv",
    "quality_score",
}


def _parse_aware_timestamp(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def _valid_sha256(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) is not None


def _valid_safe_diagnostic(error: object, diagnostic_id: object) -> bool:
    if not isinstance(diagnostic_id, str) or re.fullmatch(r"[a-f0-9]{12}", diagnostic_id) is None:
        return False
    return error == (f"Screening inputs are unavailable. Diagnostic ID: {diagnostic_id}.")


def _valid_observation(
    entry: object,
    *,
    require_source_fetched_at: bool = False,
    require_as_of: bool = False,
    max_as_of_age: timedelta | None = None,
) -> bool:
    if not isinstance(entry, dict):
        return False
    status = entry.get("status", "observed")
    if status not in {"observed", "unavailable"}:
        return False
    retrieved = _parse_aware_timestamp(entry.get("retrieved_at"))
    if (
        not isinstance(entry.get("source"), str)
        or not entry["source"]
        or not _valid_sha256(entry.get("sha256"))
        or retrieved is None
        or retrieved > datetime.now(timezone.utc)
    ):
        return False
    if require_source_fetched_at:
        fetched = _parse_aware_timestamp(entry.get("source_fetched_at"))
        if fetched is None or fetched > datetime.now(timezone.utc):
            return False
    if status == "unavailable":
        return (
            not require_as_of and entry.get("as_of") is None and (entry.get("rows") == 0 or entry.get("columns") == 0)
        )
    if require_as_of:
        observed = _parse_aware_timestamp(entry.get("as_of"))
        now = datetime.now(timezone.utc)
        if observed is None or observed > now or (max_as_of_age is not None and now - observed > max_as_of_age):
            return False
    return True


def _observation_is_unavailable(entry: object) -> bool:
    return isinstance(entry, dict) and entry.get("status") == "unavailable"


def _valid_auxiliary_observation(entry: object) -> bool:
    if not isinstance(entry, dict) or entry.get("status") not in {"observed", "unavailable"}:
        return False
    retrieved = _parse_aware_timestamp(entry.get("retrieved_at"))
    attempted = _parse_aware_timestamp(entry.get("attempted_at"))
    fetched = _parse_aware_timestamp(entry.get("source_fetched_at"))
    now = datetime.now(timezone.utc)
    if (
        not isinstance(entry.get("source"), str)
        or not entry["source"]
        or retrieved is None
        or attempted is None
        or retrieved > now
        or attempted > now
    ):
        return False
    if entry["status"] == "unavailable":
        return entry.get("source_fetched_at") is None and entry.get("sha256") is None
    return fetched is not None and fetched <= now and _valid_sha256(entry.get("sha256"))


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


def _valid_quality_provenance(
    value: object,
    ticker: str,
    asset_type: str,
    price_currency: str,
    statement_currency: str | None,
    *,
    require_dividends: bool = False,
    analysis_periods: int | None = None,
) -> bool:
    if not isinstance(value, dict) or value.get("provider") not in {"yfinance", "sharadar"}:
        return False
    if value.get("ticker") != ticker or not isinstance(value.get("observations"), dict):
        return False
    if value.get("denominations") != {
        "price_currency": price_currency,
        "statement_currency": statement_currency,
    }:
        return False
    if not valid_provider_asset_identity(value.get("asset_identity"), ticker, asset_type):
        return False
    observations = value["observations"]
    temporal_keys = {"financials", "balance_sheet", "cashflow", "dividends", "history"}
    required_temporal = {
        "stock": {"financials", "balance_sheet", "cashflow"},
        "financial": {"financials", "balance_sheet"},
    }.get(asset_type, set())
    if require_dividends:
        required_temporal.add("dividends")
    if not observations or any(
        key not in observations or _observation_is_unavailable(observations[key]) for key in required_temporal
    ):
        return False
    if not any(
        _is_current_price_observation(key) and not _observation_is_unavailable(entry)
        for key, entry in observations.items()
    ):
        return False
    for key, entry in observations.items():
        current_price = _is_current_price_observation(key)
        temporal = key in temporal_keys or key.startswith("history:")
        unavailable = _observation_is_unavailable(entry)
        optional_unavailable = unavailable and temporal and key not in required_temporal and not current_price
        if (
            (unavailable and not optional_unavailable)
            or not _valid_observation(
                entry,
                require_as_of=temporal and not optional_unavailable,
                max_as_of_age=timedelta(days=7) if current_price else None,
            )
            or entry.get("source") != value["provider"]
        ):
            return False
    if value["provider"] == "sharadar":
        requires_sf1 = any(
            key in observations and not _observation_is_unavailable(observations[key])
            for key in {"financials", "balance_sheet", "cashflow", "dividends"}
        )
        if not valid_sharadar_source_observations(
            value.get("source_observations"),
            schema_version=value.get("source_observation_schema_version"),
            observations=observations,
            ticker=ticker,
            asset_type=asset_type,
            requires_sf1=requires_sf1,
            requires_beta=False,
            analysis_periods=analysis_periods,
        ):
            return False
    auxiliary = value.get("auxiliary")
    if asset_type == "fii" and (
        not isinstance(auxiliary, dict)
        or set(auxiliary) != {"fii_fundamentals"}
        or not isinstance(auxiliary.get("fii_fundamentals"), dict)
        or auxiliary["fii_fundamentals"].get("source") != expected_fii_source_url(ticker)
    ):
        return False
    if auxiliary is not None:
        if not isinstance(auxiliary, dict):
            return False
        for entry in auxiliary.values():
            if not _valid_auxiliary_observation(entry):
                return False
    return True


def _valid_fii_published_identity(data: dict, expected_identity: dict | None) -> bool:
    if data.get("type") != "fii":
        return True
    params = expected_identity.get("fii_params") if isinstance(expected_identity, dict) else None
    annual_dividend = data.get("annual_dividend")
    dividend_growth = data.get("dividend_growth")
    perpetual_growth = data.get("perpetual_growth")
    projection_years = data.get("projection_years")
    has_model_evidence = any(
        value is not None for value in (annual_dividend, dividend_growth, perpetual_growth, projection_years)
    )
    valuation_fields = [
        data.get(f"{prefix}_{suffix}") for suffix in ("10y", "5y", "damo") for prefix in ("coe", "pv", "p_pv")
    ]
    if not has_model_evidence:
        return all(value is None for value in (*valuation_fields, data.get("avg_p_pv")))
    if expected_identity is not None and not isinstance(params, dict):
        return False
    if (
        not isinstance(annual_dividend, (int, float))
        or isinstance(annual_dividend, bool)
        or not np.isfinite(annual_dividend)
        or annual_dividend <= 0
        or (dividend_growth is not None and (not np.isfinite(dividend_growth) or dividend_growth <= -1))
        or not isinstance(perpetual_growth, (int, float))
        or isinstance(perpetual_growth, bool)
        or not np.isfinite(perpetual_growth)
        or perpetual_growth <= -1
        or not isinstance(projection_years, int)
        or isinstance(projection_years, bool)
        or not 1 <= projection_years <= 50
        or (params is not None and params.get("perpetual_growth") != perpetual_growth)
        or projection_years != PROJECTION_YEARS
    ):
        return False
    if params is not None and params.get("beta_re") is not None:
        expected_beta = params["beta_re"]
        if (
            not isinstance(expected_beta, (int, float))
            or isinstance(expected_beta, bool)
            or not np.isfinite(expected_beta)
            or data.get("beta") != float(expected_beta)
        ):
            return False
    ratios: list[float] = []
    for suffix in ("10y", "5y", "damo"):
        present_value = data.get(f"pv_{suffix}")
        ratio = data.get(f"p_pv_{suffix}")
        expected_coe = data.get(f"coe_{suffix}")
        if params is not None:
            expected_coe = params.get(f"coe_{suffix}")
            if suffix == "damo" and expected_coe is None:
                beta = params.get("beta_re") if params.get("beta_re") is not None else data.get("beta")
                inputs = (params.get("us_rf"), params.get("us_erp"), params.get("erp"), beta)
                if all(value is not None for value in inputs):
                    expected_coe = float(inputs[0]) + float(inputs[3]) * float(inputs[1]) + float(inputs[2])
        published_coe = None
        if expected_coe is not None:
            if (
                isinstance(expected_coe, bool)
                or not isinstance(expected_coe, (int, float))
                or not np.isfinite(expected_coe)
            ):
                return False
            published_coe = published_finite_value(float(expected_coe), 6)
        if published_coe is None:
            if any(value is not None for value in (data.get(f"coe_{suffix}"), present_value, ratio)):
                return False
            continue
        if data.get(f"coe_{suffix}") != published_coe:
            return False
        expected_pv, _ = _ddm_h_model(
            data["annual_dividend"],
            published_coe,
            data["perpetual_growth"],
            data["dividend_growth"],
            data["projection_years"],
        )
        expected_published_pv = published_positive_value(expected_pv, 2)
        expected_ratio = published_positive_ratio(data["price"], expected_published_pv, 4)
        if present_value != expected_published_pv or ratio != expected_ratio:
            return False
        if ratio is not None:
            ratios.append(ratio)
    expected_average = published_positive_average(ratios, 4)
    return data.get("avg_p_pv") == expected_average


def validate_fii_market_params_dict(value: object) -> None:
    expected_keys = {
        "us_rf",
        "us_erp",
        "selic",
        "erp",
        "beta_re",
        "perpetual_growth",
        "fetched_at",
        "coe_10y",
        "coe_5y",
        "coe_damo",
        "provenance",
    }
    if not isinstance(value, dict) or set(value) != expected_keys:
        raise ValueError("Stock Selection engine returned malformed FII market data")
    if not all(
        isinstance(value.get(field), (int, float))
        and not isinstance(value[field], bool)
        and np.isfinite(value[field])
        and value[field] > 0
        for field in ("us_rf", "us_erp", "erp")
    ):
        raise ValueError("Stock Selection engine returned malformed FII market data")
    perpetual_growth = value.get("perpetual_growth")
    if (
        not isinstance(perpetual_growth, (int, float))
        or isinstance(perpetual_growth, bool)
        or not np.isfinite(perpetual_growth)
        or not -0.05 <= perpetual_growth <= 0.10
    ):
        raise ValueError("Stock Selection engine returned malformed FII market data")
    for field_name, lower, upper in (
        ("selic", 0.0, 1.0),
        ("beta_re", -5.0, 10.0),
        ("coe_10y", 0.0, 0.5),
        ("coe_5y", 0.0, 0.5),
        ("coe_damo", 0.0, 0.5),
    ):
        field_value = value.get(field_name)
        if field_value is not None and (
            not isinstance(field_value, (int, float))
            or isinstance(field_value, bool)
            or not np.isfinite(field_value)
            or not lower <= field_value <= upper
        ):
            raise ValueError("Stock Selection engine returned malformed FII market data")
    provenance = value.get("provenance")
    required_sources = ("us_rf", "us_erp", "erp")
    if not isinstance(provenance, dict) or not all(
        _valid_observation(provenance.get(field), require_source_fetched_at=True) for field in required_sources
    ):
        raise ValueError("Stock Selection engine returned malformed FII market data")
    fetched_at = _parse_aware_timestamp(value.get("fetched_at"))
    source_times = [_parse_aware_timestamp(provenance[field].get("source_fetched_at")) for field in required_sources]
    if (
        fetched_at is None
        or fetched_at > datetime.now(timezone.utc)
        or any(timestamp is None for timestamp in source_times)
        or fetched_at != min(source_times)
    ):
        raise ValueError("Stock Selection engine returned malformed FII market data")

    override_fields = ("coe_10y", "coe_5y", "coe_damo", "beta_re", "perpetual_growth")
    for field_name in override_fields:
        status = provenance.get(field_name, {}).get("status") if isinstance(provenance.get(field_name), dict) else None
        if status == "user_override" and value.get(field_name) is None:
            raise ValueError("Stock Selection engine returned malformed FII market data")
        if (
            field_name in {"coe_10y", "coe_5y", "beta_re"}
            and value.get(field_name) is not None
            and status != "user_override"
        ):
            raise ValueError("Stock Selection engine returned malformed FII market data")
    damo_status = provenance.get("coe_damo", {}).get("status") if isinstance(provenance.get("coe_damo"), dict) else None
    expected_damo = value.get("coe_damo") if damo_status == "user_override" else None
    if damo_status != "user_override" and value.get("beta_re") is not None:
        expected_damo = value["us_rf"] + value["beta_re"] * value["us_erp"] + value["erp"]
    if value.get("coe_damo") != expected_damo:
        raise ValueError("Stock Selection engine returned malformed FII market data")


def _valid_quality_result_dict(data: object, *, expected_identity: dict | None = None) -> bool:
    if not isinstance(data, dict) or set(data) != set(QualityResult.__dataclass_fields__):
        return False
    ticker = data.get("ticker")
    if not isinstance(ticker, str) or normalize_ticker(ticker) != ticker:
        return False
    if data.get("type") not in {"stock", "financial", "reit", "fii", "etf"}:
        return False
    if not isinstance(data.get("warnings"), list) or not all(isinstance(item, str) for item in data["warnings"]):
        return False
    if not is_valid_security_name(data.get("name"), allow_empty=True):
        return False
    if any(not is_valid_optional_display_text(data.get(field)) for field in ("sector", "segmento", "gestor")):
        return False
    if any(
        value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or not np.isfinite(value))
        for key, value in data.items()
        if key in _QUALITY_NUMERIC_FIELDS
    ):
        return False
    if data.get("f_score") is not None and not isinstance(data["f_score"], int):
        return False
    if data.get("f_score_max") is not None and not isinstance(data["f_score_max"], int):
        return False
    breakdown = data.get("f_breakdown")
    if breakdown is not None and (
        not isinstance(breakdown, dict)
        or not all(
            isinstance(key, str) and isinstance(value, int) and not isinstance(value, bool) and value in {0, 1}
            for key, value in breakdown.items()
        )
    ):
        return False
    if data.get("error") is None:
        expected_score_type = {
            "stock": NonFinancialFScore,
            "financial": FinancialFScore,
        }.get(data["type"])
        if expected_score_type is None:
            if any(data.get(field) is not None for field in ("f_score", "f_score_max", "f_breakdown", "f_score_sma")):
                return False
        else:
            expected_keys = {field.name for field in fields(expected_score_type)}
            expected_max = len(expected_keys)
            if (
                not isinstance(data.get("f_score"), int)
                or data.get("f_score_max") != expected_max
                or not isinstance(breakdown, dict)
                or set(breakdown) != expected_keys
                or sum(breakdown.values()) != data["f_score"]
                or not 0 <= data["f_score"] <= expected_max
                or (data.get("f_score_sma") is not None and not 0 <= data["f_score_sma"] <= expected_max)
            ):
                return False
    cached_at = _parse_aware_timestamp(data.get("cached_at"))
    if cached_at is None or cached_at > datetime.now(timezone.utc):
        return False
    if data.get("error") is None and expected_identity is not None and data.get("cache_identity") != expected_identity:
        return False
    if data.get("error") is not None:
        error_only_fields = {
            "ticker",
            "name",
            "type",
            "cached_at",
            "cache_identity",
            "warnings",
            "error",
            "diagnostic_id",
        }
        return _valid_safe_diagnostic(data["error"], data.get("diagnostic_id")) and all(
            value is None for key, value in data.items() if key not in error_only_fields
        )
    return (
        isinstance(data.get("price"), (int, float))
        and not isinstance(data["price"], bool)
        and np.isfinite(data["price"])
        and data["price"] > 0
        and isinstance(data.get("currency"), str)
        and re.fullmatch(r"[A-Z]{3}", data["currency"]) is not None
        and (
            data.get("statement_currency") is None
            or (
                isinstance(data["statement_currency"], str)
                and re.fullmatch(r"[A-Z]{3}", data["statement_currency"]) is not None
            )
        )
        and (data["type"] != "etf" or data.get("statement_currency") is None)
        and (
            data.get("statement_currency") == data["currency"]
            or all(
                data.get(field) is None
                for field in (
                    "pe_ratio",
                    "peg_ratio",
                    "free_cash_flow_yield",
                    "ffo_per_share",
                    "ffo_momentum",
                    "earnings_plus_da_per_share",
                    "earnings_plus_da_momentum",
                )
            )
        )
        and data.get("diagnostic_id") is None
        and _valid_fii_published_identity(data, expected_identity)
        and _valid_quality_provenance(
            data.get("data_provenance"),
            ticker,
            data["type"],
            data["currency"],
            data.get("statement_currency"),
            require_dividends=data["type"] == "fii" and data.get("annual_dividend") is not None,
            analysis_periods=(expected_identity.get("sma_periods") if isinstance(expected_identity, dict) else None),
        )
        and (expected_identity is None or data["data_provenance"]["provider"] == expected_identity.get("data_source"))
    )


def validate_quality_result_dict(data: object, *, expected_identity: dict | None = None) -> None:
    if not _valid_quality_result_dict(data, expected_identity=expected_identity):
        raise ValueError("Stock Selection engine returned a malformed quality row")


def _normalize_unique_tickers(tickers: list[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in tickers:
        ticker = normalize_ticker(raw)
        if ticker and ticker not in seen:
            out.append(ticker)
            seen.add(ticker)
    return out


def compute_quality_metrics(ticker_obj, info: dict | None = None) -> dict:
    metrics: dict = {}
    info = info or {}

    try:
        inc = ticker_obj.financials
        bs = ticker_obj.balance_sheet
        cf = ticker_obj.cashflow
    except MarketDataFault:
        raise
    except Exception:
        return metrics

    if inc is None or inc.empty:
        return metrics

    try:
        require_aligned_annual_periods({"income": inc}, 2)
        current_pair_is_consecutive = True
    except FinancialPeriodError:
        current_pair_is_consecutive = False

    ni = _get_optional_value(inc, 0, NET_INCOME_COMMON_KEY, NET_INCOME_KEY)
    equity = _get_optional_value(bs, 0, STOCKHOLDERS_EQUITY_KEY) if bs is not None and not bs.empty else None
    if equity is not None and equity > 0 and ni is not None:
        metrics["roe"] = round(ni / equity, 4)

    if bs is not None and not bs.empty:
        roic_val, _ = calculate_roic(inc, bs)
        if roic_val is not None:
            metrics["roic"] = round(roic_val, 4)

    total_debt = _get_optional_value(bs, 0, TOTAL_DEBT_KEY) if bs is not None and not bs.empty else None
    if equity is not None and equity > 0 and total_debt is not None:
        metrics["debt_to_equity"] = round(total_debt / equity, 2)

    if bs is not None and not bs.empty:
        ca = _get_optional_value(bs, 0, TOTAL_CURRENT_ASSETS_KEY)
        cl = _get_optional_value(bs, 0, TOTAL_CURRENT_LIABILITIES_KEY)
        if ca is not None and cl is not None and cl > 0:
            metrics["current_ratio"] = round(ca / cl, 2)

    if current_pair_is_consecutive:
        rev_curr = _get_optional_value(inc, 0, TOTAL_REVENUE_KEY)
        rev_prev = _get_optional_value(inc, 1, TOTAL_REVENUE_KEY)
        if rev_curr is not None and rev_prev is not None and rev_prev > 0:
            metrics["revenue_growth_yoy"] = round((rev_curr - rev_prev) / rev_prev, 4)

    if inc.shape[1] >= 4:
        rev_curr = _get_optional_value(inc, 0, TOTAL_REVENUE_KEY)
        rev_3y = _get_optional_value(inc, 3, TOTAL_REVENUE_KEY)
        try:
            require_aligned_annual_periods({"income": inc}, 4)
            periods_are_consecutive = True
        except FinancialPeriodError:
            periods_are_consecutive = False
        if periods_are_consecutive and rev_curr is not None and rev_3y is not None and rev_3y > 0 and rev_curr > 0:
            metrics["revenue_growth_3y_cagr"] = round((rev_curr / rev_3y) ** (1 / 3) - 1, 4)

    rev = _get_optional_value(inc, 0, TOTAL_REVENUE_KEY)
    if rev is not None and rev > 0:
        gp = _get_optional_value(inc, 0, GROSS_PROFIT_KEY)
        if gp is not None:
            metrics["gross_margin"] = round(gp / rev, 4)

        oi = _get_optional_value(inc, 0, OPERATING_INCOME_KEY)
        if oi is not None:
            metrics["operating_margin"] = round(oi / rev, 4)

        if ni is not None:
            metrics["net_margin"] = round(ni / rev, 4)

    if current_pair_is_consecutive:
        rev_curr = _get_optional_value(inc, 0, TOTAL_REVENUE_KEY)
        rev_prev = _get_optional_value(inc, 1, TOTAL_REVENUE_KEY)
        if rev_curr is not None and rev_prev is not None and rev_curr > 0 and rev_prev > 0:
            gp_curr = _get_optional_value(inc, 0, GROSS_PROFIT_KEY)
            gp_prev = _get_optional_value(inc, 1, GROSS_PROFIT_KEY)
            if gp_curr is not None and gp_prev is not None:
                gm_curr = gp_curr / rev_curr
                gm_prev = gp_prev / rev_prev
                metrics["gross_margin_trend"] = round(gm_curr - gm_prev, 4)

            oi_curr = _get_optional_value(inc, 0, OPERATING_INCOME_KEY)
            oi_prev = _get_optional_value(inc, 1, OPERATING_INCOME_KEY)
            if oi_curr is not None and oi_prev is not None:
                om_curr = oi_curr / rev_curr
                om_prev = oi_prev / rev_prev
                metrics["operating_margin_trend"] = round(om_curr - om_prev, 4)

    if cf is not None and not cf.empty:
        fcf = _get_optional_value(cf, 0, FREE_CASH_FLOW_KEY)
        market_cap = info.get("marketCap")
        if fcf is not None and market_cap and market_cap > 0:
            metrics["free_cash_flow_yield"] = round(fcf / market_cap, 4)

    return metrics


def _interpolate(val: float, low: float, high: float) -> float:
    if val <= low:
        return 0.0
    if val >= high:
        return 1.0
    return (val - low) / (high - low)


def compute_composite_score(f_score: int, f_score_max: int, metrics: dict) -> float | None:
    growth_3y = metrics.get("revenue_growth_3y_cagr")
    growth = growth_3y if growth_3y is not None else metrics.get("revenue_growth_yoy")
    available_trends = [
        trend
        for trend in (metrics.get("gross_margin_trend"), metrics.get("operating_margin_trend"))
        if trend is not None
    ]
    if (
        f_score_max <= 0
        or not 0 <= f_score <= f_score_max
        or any(metrics.get(key) is None for key in ("roic", "debt_to_equity", "current_ratio"))
        or growth is None
        or not available_trends
    ):
        return None

    score = 0.0

    score += (f_score / f_score_max) * 40

    roic = metrics["roic"]
    score += _interpolate(roic, 0.05, 0.15) * 15

    de = metrics["debt_to_equity"]
    score += (1 - _interpolate(de, 0.5, 2.0)) * 10

    cr = metrics["current_ratio"]
    score += _interpolate(cr, 1.0, 2.0) * 10

    score += _interpolate(growth, 0.0, 0.15) * 10

    avg_trend = sum(available_trends) / len(available_trends)
    score += _interpolate(avg_trend, -0.02, 0.02) * 15

    return round(score, 1)


_TICKER_REGEX = re.compile(r"^[A-Z0-9.\-^]+$")
_MAX_TICKER_LENGTH = 20


_VALID_DATA_SOURCES = {"yfinance", "sharadar"}


def _safe_ticker_path(data_dir: str, ticker: str, data_source: str = "yfinance") -> Path:
    safe = ticker.upper()
    if not _TICKER_REGEX.match(safe):
        raise ValueError(f"Refusing to construct cache path for ticker {ticker!r}")
    if len(safe) > _MAX_TICKER_LENGTH:
        raise ValueError(f"Refusing to construct cache path for overlong ticker {ticker!r}")
    if data_source not in _VALID_DATA_SOURCES:
        raise ValueError(f"Refusing to construct cache path for data_source {data_source!r}")
    cache_root = (Path(data_dir) / CACHE_DIR).resolve()
    path = (cache_root / data_source / f"{safe}.json").resolve()
    if not path.is_relative_to(cache_root):
        raise ValueError(f"Cache path for ticker {ticker!r} escapes {cache_root}")
    return path


def _cache_path(data_dir: str, ticker: str, data_source: str = "yfinance") -> Path:
    return _safe_ticker_path(data_dir, ticker, data_source)


def _screening_cache_identity(
    ticker: str,
    data_source: str = "yfinance",
    *,
    sma_periods: int = DEFAULT_SMA_PERIODS,
    fii_params: FIIMarketParams | None = None,
) -> dict:
    normalized = normalize_ticker(ticker)
    return {
        "schema_version": SCREENING_CACHE_SCHEMA_VERSION,
        "algorithm_version": SCREENING_ALGORITHM_VERSION,
        "ticker": normalized,
        "data_source": data_source,
        "sma_periods": sma_periods,
        "fii_params": (
            fii_params.cache_identity() if is_brazilian_fii_candidate(normalized) and fii_params is not None else None
        ),
    }


_BUILT_IN_PROVIDER_PLUGINS = {"provider": None, "fii_fundamentals": None}


def _read_cache(
    data_dir: str,
    ticker: str,
    data_source: str = "yfinance",
    *,
    identity: dict | None = None,
    provider_plugins: dict | None = None,
) -> QualityResult | None:
    try:
        path = _cache_path(data_dir, ticker, data_source)
    except ValueError:
        return None
    if not path.exists():
        return None
    try:
        envelope = json.loads(path.read_text())
        expected = identity or _screening_cache_identity(ticker, data_source)
        if (
            envelope.get("schema_version") != SCREENING_CACHE_SCHEMA_VERSION
            or envelope.get("identity") != expected
            or envelope.get("provider_plugins") != (provider_plugins or _BUILT_IN_PROVIDER_PLUGINS)
        ):
            return None
        data = envelope.get("result")
        if (
            not isinstance(data, dict)
            or data.get("error")
            or not _valid_quality_result_dict(data, expected_identity=expected)
        ):
            return None
        serialized = json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        if envelope.get("result_sha256") != hashlib.sha256(serialized).hexdigest():
            return None
        cached_at = _parse_aware_timestamp(data.get("cached_at"))
        if cached_at is None:
            return None
        age = datetime.now(timezone.utc) - cached_at
        if age < timedelta(0) or age > timedelta(hours=SCREENING_CACHE_TTL_HOURS):
            return None
        return QualityResult(**data)
    except Exception:
        return None


def _write_cache(
    data_dir: str,
    result: QualityResult,
    data_source: str = "yfinance",
    *,
    identity: dict | None = None,
    provider_plugins: dict | None = None,
):
    if result.error:
        return
    try:
        path = _cache_path(data_dir, result.ticker, data_source)
    except ValueError:
        return
    expected = identity or _screening_cache_identity(result.ticker, data_source)
    result.cache_identity = expected
    payload = result.to_dict()
    if not _valid_quality_result_dict(payload, expected_identity=expected):
        raise ValueError("Refusing to publish or cache a malformed Stock Selection result")
    auxiliary = result.data_provenance.get("auxiliary") if isinstance(result.data_provenance, dict) else None
    if isinstance(auxiliary, dict) and any(
        isinstance(entry, dict) and entry.get("status") == "unavailable" for entry in auxiliary.values()
    ):
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    envelope = {
        "schema_version": SCREENING_CACHE_SCHEMA_VERSION,
        "identity": expected,
        "provider_plugins": provider_plugins or _BUILT_IN_PROVIDER_PLUGINS,
        "result": payload,
        "result_sha256": hashlib.sha256(serialized).hexdigest(),
    }
    fd, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(envelope, handle, default=str, sort_keys=True, separators=(",", ":"))
            handle.write("\n")
        os.replace(temporary_name, path)
    finally:
        Path(temporary_name).unlink(missing_ok=True)


YAHOO_OBSERVATION_TTL = timedelta(hours=1)
YAHOO_OBSERVATION_LIMIT = 8192
_yahoo_observations: OrderedDict[tuple[str, str], tuple[object, datetime]] = OrderedDict()
_yahoo_observations_lock = threading.Lock()

SHARADAR_TICKER_WORKERS = 8
_ticker_worker = threading.local()


def _copied_yahoo_value(value: object) -> object:
    if isinstance(value, (pd.DataFrame, pd.Series)):
        return value.copy(deep=True)
    return copy.deepcopy(value)


def _reusable_yahoo_value(value: object) -> bool:
    return isinstance(value, (pd.DataFrame, pd.Series)) and not value.empty


def _yahoo_observation(provider_ticker: str, query: str, fetch: Callable[[], object]) -> tuple[object, datetime]:
    key = (provider_ticker, query)
    with _yahoo_observations_lock:
        now = datetime.now(timezone.utc)
        while _yahoo_observations:
            oldest = next(iter(_yahoo_observations))
            if timedelta(0) <= now - _yahoo_observations[oldest][1] <= YAHOO_OBSERVATION_TTL:
                break
            del _yahoo_observations[oldest]
        kept = _yahoo_observations.get(key)
        if kept is not None and not timedelta(0) <= now - kept[1] <= YAHOO_OBSERVATION_TTL:
            del _yahoo_observations[key]
            kept = None
    if kept is not None:
        return _copied_yahoo_value(kept[0]), kept[1]
    value = fetch()
    retrieved_at = datetime.now(timezone.utc)
    if _reusable_yahoo_value(value):
        stored = _copied_yahoo_value(value)
        with _yahoo_observations_lock:
            _yahoo_observations.pop(key, None)
            _yahoo_observations[key] = (stored, retrieved_at)
            while len(_yahoo_observations) > YAHOO_OBSERVATION_LIMIT:
                _yahoo_observations.popitem(last=False)
    return value, retrieved_at


def _forget_yahoo_observations(keys: list[tuple[str, str]]) -> None:
    with _yahoo_observations_lock:
        for key in keys:
            _yahoo_observations.pop(key, None)


def engine_cancel_check(engine: object) -> None:
    cancel_check = getattr(_ticker_worker, "cancel_check", None) or getattr(engine, "_cancel_check", None)
    if cancel_check is not None:
        cancel_check()


@contextmanager
def ordered_ticker_work(
    tickers: list[str],
    work: Callable[[str], object],
    *,
    concurrent: Callable[[str], bool],
    cancel_check: Callable[[], None] | None,
) -> Iterator[Iterator[tuple[str, object]]]:
    left = threading.Event()

    def worker_cancel_check() -> None:
        if left.is_set():
            raise StockSelectionAbandoned("Stock Selection request was abandoned")
        if cancel_check is not None:
            cancel_check()

    def run(ticker: str) -> object:
        _ticker_worker.cancel_check = worker_cancel_check
        try:
            return work(ticker)
        finally:
            _ticker_worker.cancel_check = None

    executor = ThreadPoolExecutor(max_workers=SHARADAR_TICKER_WORKERS, thread_name_prefix="stock-selection")
    try:
        futures = {ticker: executor.submit(run, ticker) for ticker in tickers if concurrent(ticker)}
        yield ((ticker, futures[ticker].result() if ticker in futures else work(ticker)) for ticker in tickers)
    finally:
        left.set()
        executor.shutdown(wait=False, cancel_futures=True)


def _yahoo_history_query(query: dict) -> dict:
    if query.get("interval") != "1mo":
        return query
    years = int(query["period"].removesuffix("y"))
    first_month = (pd.Timestamp.now(tz="UTC") - pd.DateOffset(years=years, months=1)).replace(day=1)
    return {**query, "period": None, "start": first_month.date().isoformat()}


class TickerData:
    def __init__(
        self,
        ticker: str,
        source: str = "yfinance",
        provider: MarketDataProvider | None = None,
        *,
        include_beta: bool = False,
        cancel_check: Callable[[], None] | None = None,
    ):
        self.ticker = ticker
        self.source = source
        self.__yf = None
        self._provider = provider
        self._include_beta = include_beta
        self._memo: dict[str, object] = {}
        self._observations: dict[str, dict] = {}
        self._source_observations: dict[str, dict] = {}
        self._yahoo_retrievals: list[datetime] = []
        self._yahoo_keys: list[tuple[str, str]] = []
        self._used_yahoo_keys: set[tuple[str, str]] = set()
        self._cancel_check = cancel_check

    def _check_cancel(self) -> None:
        if self._cancel_check is not None:
            self._cancel_check()

    @property
    def _named(self) -> bool:
        return self.source != BUILT_IN_PROVIDER and self._provider is not None

    @property
    def _yf(self):
        self._check_cancel()
        if self.__yf is None:
            self.__yf = yf.Ticker(yfinance_provider_ticker(self.ticker))
        return self.__yf

    def _yahoo(self, query: str, fetch: Callable[[yf.Ticker], object]) -> object:
        key = (yfinance_provider_ticker(self.ticker), query)
        value, retrieved_at = _yahoo_observation(*key, lambda: fetch(self._yf))
        self._yahoo_keys.append(key)
        self._used_yahoo_keys.add(key)
        self._yahoo_retrievals.append(retrieved_at)
        return value

    def forget_yahoo_observations(self) -> None:
        _forget_yahoo_observations(sorted(self._used_yahoo_keys))

    @staticmethod
    def _fingerprint(value) -> tuple[str, dict]:
        def normalized_as_of(candidates) -> str | None:
            try:
                if not isinstance(candidates, pd.DatetimeIndex) and not pd.api.types.is_datetime64_any_dtype(
                    candidates.dtype
                ):
                    return None
                converted = pd.DatetimeIndex(candidates)
                finite = converted[~pd.isna(converted)]
                if not len(finite):
                    return None
                observed = pd.Timestamp(finite.max())
                observed = observed.tz_localize("UTC") if observed.tzinfo is None else observed.tz_convert("UTC")
                return observed.isoformat()
            except Exception:
                return None

        if isinstance(value, pd.DataFrame):
            digest = hashlib.sha256()
            digest.update("|".join(map(str, value.columns)).encode())
            digest.update("|".join(map(str, value.index)).encode())
            digest.update(pd.util.hash_pandas_object(value, index=True).values.tobytes())
            as_of = next(
                (
                    timestamp
                    for candidates in (value.index, value.columns)
                    if (timestamp := normalized_as_of(candidates))
                ),
                None,
            )
            return digest.hexdigest(), {
                "rows": int(value.shape[0]),
                "columns": int(value.shape[1]),
                "as_of": as_of,
                "status": "unavailable" if value.empty else "observed",
            }
        if isinstance(value, pd.Series):
            digest = hashlib.sha256(pd.util.hash_pandas_object(value, index=True).values.tobytes()).hexdigest()
            as_of = normalized_as_of(value.index) if len(value) else None
            return digest, {
                "rows": int(len(value)),
                "as_of": as_of,
                "status": "unavailable" if value.empty else "observed",
            }
        encoded = json.dumps(
            _sanitize_jsonable_screening(value), default=str, sort_keys=True, separators=(",", ":")
        ).encode()
        return hashlib.sha256(encoded).hexdigest(), {"keys": len(value) if isinstance(value, dict) else None}

    def _remember(self, key: str, loader):
        self._check_cancel()
        if key not in self._memo:
            captured_sources = {}
            self._yahoo_retrievals = []
            self._yahoo_keys = []
            if self._named:
                with self._provider.capture_provenance() as captured_sources:
                    value = loader()
                if self.source == "sharadar" and any(
                    sharadar_source_observation(entry) is None for entry in captured_sources.values()
                ):
                    raise SourceInvalid(key)
                if self._mixes_annual_snapshots(captured_sources):
                    raise SourceInvalid(key)
            else:
                try:
                    value = loader()
                except StockSelectionAbandoned:
                    raise
                except Exception:
                    _forget_yahoo_observations(self._yahoo_keys)
                    raise
            self._check_cancel()
            self._memo[key] = value
            digest, shape = self._fingerprint(value)
            retrieved_at = min(self._yahoo_retrievals, default=datetime.now(timezone.utc))
            self._observations[key] = {
                "source": self.source,
                "sha256": digest,
                "retrieved_at": retrieved_at.isoformat(),
                **shape,
            }
            if self.source == "sharadar":
                self._observations[key]["source_identities"] = [
                    captured_sources[source_key]["identity"] for source_key in sorted(captured_sources)
                ]
                self._source_observations.update(captured_sources)
        return self._memo[key]

    def _mixes_annual_snapshots(self, captured_sources: dict[str, dict]) -> bool:
        return any(
            entry["identity"].get("table") == "SF1"
            and source_key in self._source_observations
            and self._source_observations[source_key]["sha256"] != entry["sha256"]
            for source_key, entry in captured_sources.items()
        )

    def provenance(self) -> dict:
        info = self._memo.get("info") if isinstance(self._memo.get("info"), dict) else {}
        quote_type = str(info.get("quoteType") or "").upper()
        result = {
            "provider": self.source,
            "ticker": self.ticker,
            "observations": dict(self._observations),
            "denominations": {
                "price_currency": _normalized_statement_currency(info.get("currency")),
                "statement_currency": (
                    None
                    if quote_type in {"ETF", "MUTUALFUND"}
                    else _normalized_statement_currency(info.get("financialCurrency"))
                ),
            },
        }
        if self._named:
            result["provider_plugin"] = dict(self._provider.provider_plugin)
        if self.source == "sharadar" and self._provider:
            result["source_observation_schema_version"] = SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION
            result["source_observations"] = [
                self._source_observations[key].copy() for key in sorted(self._source_observations)
            ]
        if is_brazilian_fii_candidate(self.ticker) and "info" in self._memo:
            result["asset_identity"] = provider_asset_identity(self._memo["info"])
        return result

    @property
    def financials(self) -> pd.DataFrame:
        loader = (
            (lambda: self._provider.statements(self.ticker, "income"))
            if self._named
            else (lambda: self._yahoo("financials", lambda yf_ticker: yf_ticker.financials))
        )
        return self._remember("financials", lambda: self._current_statement(loader(), "income"))

    @property
    def balance_sheet(self) -> pd.DataFrame:
        loader = (
            (lambda: self._provider.statements(self.ticker, "balance"))
            if self._named
            else (lambda: self._yahoo("balance_sheet", lambda yf_ticker: yf_ticker.balance_sheet))
        )
        return self._remember("balance_sheet", lambda: self._current_statement(loader(), "balance sheet"))

    @property
    def cashflow(self) -> pd.DataFrame:
        loader = (
            (lambda: self._provider.statements(self.ticker, "cashflow"))
            if self._named
            else (lambda: self._yahoo("cashflow", lambda yf_ticker: yf_ticker.cashflow))
        )
        return self._remember("cashflow", lambda: self._current_statement(loader(), "cash flow"))

    @property
    def dividends(self) -> pd.Series:
        query = {"period": "6y"}
        loader = (
            (lambda: self._provider.dividends(self.ticker))
            if self._named
            else (
                lambda: self._yahoo(
                    "dividends:" + json.dumps(query, sort_keys=True, separators=(",", ":")),
                    lambda yf_ticker: yf_ticker.get_dividends(**query),
                )
            )
        )

        def load():
            value = loader()
            if value is not None and not value.empty:
                periods = chronological_observation_periods(value.index, "Dividend history")
                if self.source == "sharadar" and not annual_report_is_current(periods[-1]):
                    raise MarketDataFault("source_stale", "dividends")
            return value

        return self._remember("dividends", load)

    def _current_statement(self, frame: pd.DataFrame, label: str) -> pd.DataFrame:
        if frame is None or frame.empty or annual_report_is_current(statement_periods(frame, label)[0]):
            return frame
        if self.source == "sharadar":
            raise MarketDataFault("source_stale", label)
        return pd.DataFrame()

    @property
    def dividend_observation_kind(self) -> str:
        return "annual_fiscal" if self.source == "sharadar" else "cash_events"

    @property
    def info(self) -> dict:
        if self._named:
            return self._remember("info", lambda: self._provider.info(self.ticker, beta=self._include_beta))
        return self._remember("info", lambda: self._yf.info or {})

    def history(self, **kwargs):
        query = {"auto_adjust": False, "timeout": 10, **kwargs}
        cache_key = "history:" + json.dumps(query, sort_keys=True, separators=(",", ":"))
        if not self._named:

            def load_yfinance_history():
                if str(query.get("period")) == "5d":
                    value = self._yf.history(**query)
                else:
                    value = self._yahoo(cache_key, lambda yf_ticker: yf_ticker.history(**_yahoo_history_query(query)))
                if query.get("interval") == "1mo":
                    value = _completed_monthly_history(value)
                if value is not None and not value.empty:
                    if str(query.get("period")) == "5d":
                        if "Close" not in value.columns:
                            raise ValueError(f"Current price history is incomplete for {self.ticker}")
                        chronological_observation_periods(value.index, "Price history")
                        if pd.isna(value["Close"].iloc[-1]):
                            value = value.iloc[:-1]
                        closes = pd.to_numeric(value["Close"], errors="coerce").to_numpy(dtype=float)
                        if not closes.size or not np.isfinite(closes).all() or (closes <= 0).any():
                            raise ValueError(f"Current price history is incomplete for {self.ticker}")
                    max_age = timedelta(days=7) if str(query.get("period")) == "5d" else None
                    chronological_observation_periods(value.index, "Price history", max_age=max_age)
                return value

            return self._remember(cache_key, load_yfinance_history)

        def load_provider_history():
            period = query.get("period", "max")
            match = re.fullmatch(r"(\d+)([dy])", str(period))
            now = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize()
            if match and match.group(2) == "d":
                count = int(match.group(1))
                start = (now - pd.Timedelta(days=max(count * 3, 14))).date().isoformat()
            elif match and match.group(2) == "y":
                count = int(match.group(1))
                start = (now - pd.DateOffset(years=count) - pd.Timedelta(days=7)).date().isoformat()
            else:
                start = "1990-01-01"
            try:
                prices = self._provider.prices(self.ticker, start, force_refresh=False)
            except SourceUnavailable:
                return pd.DataFrame()
            if prices.frame.empty:
                return pd.DataFrame()
            quoted = self._memo["info"].get("currency")
            if not isinstance(quoted, str) or quoted.strip().upper() != prices.price_currency:
                raise SourceInvalid("/v1/prices")
            out = prices.frame[["Close", "Adj Close"]].copy()
            if match and match.group(2) == "d":
                out = out.tail(int(match.group(1)))
            if query.get("interval") == "1mo":
                out = out.resample("ME").last()
                current_month = now.to_period("M")
                out = out.loc[out.index.to_period("M") < current_month]
            if not out.empty:
                max_age = timedelta(days=7) if str(period) == "5d" else None
                chronological_observation_periods(out.index, "Price history", max_age=max_age)
            return out

        _ = self.info
        return self._remember(cache_key, load_provider_history)


class ScreeningEngine:
    def __init__(
        self,
        data_dir: str = "./data",
        fii_params: FIIMarketParams | None = None,
        sma_periods: int = DEFAULT_SMA_PERIODS,
        data_source: str = "yfinance",
        provider: MarketDataProvider | None = None,
        fund_provider: FundFundamentalsProvider | None = None,
    ):
        self.data_dir = data_dir
        self._fii_params = fii_params
        self._sma_periods = sma_periods
        self._data_source = data_source
        if data_source != BUILT_IN_PROVIDER and (provider is None or provider.provider_id != data_source):
            raise ValueError(f"data_source={data_source!r} requires its configured provider")
        self._provider = provider
        self._fund_provider = fund_provider
        self._resolved_tickers: dict[str, tuple[TickerData, dict, str]] = {}
        self._provider_faults: dict[str, MarketDataFault] = {}
        self._cancel_check: Callable[[], None] | None = None

    def _check_cancel(self) -> None:
        engine_cancel_check(self)

    def _make_ticker(self, ticker: str) -> TickerData:
        return TickerData(
            ticker,
            source=self._data_source,
            provider=self._provider,
            cancel_check=self._check_cancel,
        )

    def _resolve_ticker(self, ticker: str) -> tuple[TickerData, dict, str]:
        fault = self._provider_faults.get(ticker)
        if fault is not None:
            raise fault
        try:
            return self._resolve_identity(ticker)
        except MarketDataFault as exc:
            self._provider_faults[ticker] = exc
            raise

    def _resolve_identity(self, ticker: str) -> tuple[TickerData, dict, str]:
        self._check_cancel()
        ticker = validated_stock_selection_ticker_identity(ticker, data_source=self._data_source)
        if ticker in self._resolved_tickers:
            return self._resolved_tickers[ticker]

        if self._data_source == "sharadar" and is_brazilian_fii_candidate(ticker):
            selected = TickerData(
                ticker,
                source="sharadar",
                provider=self._provider,
                cancel_check=self._check_cancel,
            )
            selected_info = selected.info or {}
            if selected_info and detect_asset_type(ticker, selected_info) == "etf":
                resolved = (selected, selected_info, "etf")
                self._resolved_tickers[ticker] = resolved
                return resolved

            fallback = TickerData(ticker, source="yfinance", cancel_check=self._check_cancel)
            fallback_info = fallback.info or {}
            if not fallback_info:
                raise ScreeningDataUnavailable("provider metadata is unavailable for Brazilian ticker classification")
            fallback_type = detect_asset_type(ticker, fallback_info)
            if fallback_type != "fii" or not is_brazilian_fii_ticker(ticker, fallback_info):
                raise ScreeningDataUnavailable(
                    "Selected provider metadata is unavailable for a confirmed non-FII Brazilian ticker"
                )
            resolved = (fallback, fallback_info, fallback_type)
            self._resolved_tickers[ticker] = resolved
            return resolved

        ticker_data = self._make_ticker(ticker)
        info = ticker_data.info or {}
        if not info:
            raise ScreeningDataUnavailable("provider metadata is unavailable")
        asset_type = detect_asset_type(ticker, info)
        if is_brazilian_fii_candidate(ticker) and asset_type == "unknown":
            raise ScreeningDataUnavailable("provider metadata is unavailable for Brazilian ticker classification")
        resolved = (ticker_data, info, asset_type)
        self._resolved_tickers[ticker] = resolved
        return resolved

    def requires_fii_params(
        self,
        tickers: list[str],
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> bool:
        previous_cancel_check = getattr(self, "_cancel_check", None)
        self._cancel_check = cancel_check
        try:
            normalized = _normalize_unique_tickers(tickers)
            for ticker in normalized:
                self._check_cancel()
                if not is_brazilian_fii_candidate(ticker):
                    continue
                try:
                    if self._resolve_ticker(ticker)[2] == "fii":
                        return True
                except StockSelectionAbandoned:
                    raise
                except Exception:
                    continue
            return False
        finally:
            self._cancel_check = previous_cancel_check

    def set_fii_params(self, params: FIIMarketParams | None) -> None:
        self._fii_params = params

    def _cache_identity(self, ticker: str) -> dict:
        resolved = self._resolved_tickers.get(ticker)
        is_fii = resolved is not None and resolved[2] == "fii"
        return _screening_cache_identity(
            ticker,
            self._effective_source(ticker),
            sma_periods=self._sma_periods,
            fii_params=self._fii_params if is_fii else None,
        )

    def _cache_provider_plugins(self, ticker: str) -> dict:
        resolved = self._resolved_tickers.get(ticker)
        named = self._effective_source(ticker) != BUILT_IN_PROVIDER and self._provider is not None
        fii = resolved is not None and resolved[2] == "fii" and self._fund_provider is not None
        return {
            "provider": dict(self._provider.provider_plugin) if named else None,
            "fii_fundamentals": dict(self._fund_provider.provider_plugin) if fii else None,
        }

    def _effective_source(self, ticker: str) -> str:
        resolved = self._resolved_tickers.get(ticker)
        if resolved is not None:
            return resolved[0].source
        return self._data_source

    def run(
        self,
        tickers: list[str],
        force_refresh: bool = False,
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> dict:
        previous_cancel_check = getattr(self, "_cancel_check", None)
        self._cancel_check = cancel_check
        try:
            return self._run(tickers, force_refresh=force_refresh)
        finally:
            self._cancel_check = previous_cancel_check

    def _run(self, tickers: list[str], force_refresh: bool = False) -> dict:
        tickers = _normalize_unique_tickers(tickers)
        results = []
        cache_hits = 0

        with self._screened_tickers(tickers, force_refresh) as screened:
            for _ticker, (result, cached, cache_key, effective_source) in screened:
                self._check_cancel()
                if cache_key is not None:
                    identity, provider_plugins = cache_key
                    _write_cache(
                        self.data_dir, result, effective_source, identity=identity, provider_plugins=provider_plugins
                    )
                    self._check_cancel()
                results.append(result.to_dict())
                cache_hits += cached

        self._check_cancel()
        return {
            "results": results,
            "meta": {
                "total": len(tickers),
                "cache_hits": cache_hits,
                "computed": len(tickers) - cache_hits,
            },
        }

    def run_streaming(
        self,
        tickers: list[str],
        force_refresh: bool = False,
        *,
        cancel_check: Callable[[], None] | None = None,
    ):
        previous_cancel_check = getattr(self, "_cancel_check", None)
        self._cancel_check = cancel_check
        try:
            yield from self._run_streaming(tickers, force_refresh=force_refresh)
        finally:
            self._cancel_check = previous_cancel_check

    def _run_streaming(self, tickers: list[str], force_refresh: bool = False):
        tickers = _normalize_unique_tickers(tickers)
        total = len(tickers)
        with self._screened_tickers(tickers, force_refresh) as screened:
            for i, (ticker, (result, cached, cache_key, effective_source)) in enumerate(screened):
                self._check_cancel()
                if cache_key is not None:
                    identity, provider_plugins = cache_key
                    _write_cache(
                        self.data_dir, result, effective_source, identity=identity, provider_plugins=provider_plugins
                    )
                    self._check_cancel()
                yield (i, ticker, result.to_dict(), cached, total)

    def _screened_tickers(
        self,
        tickers: list[str],
        force_refresh: bool,
    ) -> AbstractContextManager[Iterator[tuple[str, tuple[QualityResult, bool, tuple[dict, dict] | None, str]]]]:
        return ordered_ticker_work(
            tickers,
            lambda ticker: self._screen_ticker(ticker, force_refresh),
            concurrent=lambda ticker: self._data_source == "sharadar" and not is_brazilian_fii_candidate(ticker),
            cancel_check=getattr(self, "_cancel_check", None),
        )

    def _screen_ticker(
        self, ticker: str, force_refresh: bool
    ) -> tuple[QualityResult, bool, tuple[dict, dict] | None, str]:
        self._check_cancel()
        if is_brazilian_fii_candidate(ticker):
            try:
                self._resolve_ticker(ticker)
            except StockSelectionAbandoned:
                raise
            except Exception:
                return self._screen_single(ticker), False, None, self._data_source
        identity = self._cache_identity(ticker)
        provider_plugins = self._cache_provider_plugins(ticker)
        effective_source = self._effective_source(ticker)
        if not force_refresh:
            cached = _read_cache(
                self.data_dir, ticker, effective_source, identity=identity, provider_plugins=provider_plugins
            )
            if cached is not None:
                return cached, True, None, effective_source
        return self._screen_single(ticker), False, (identity, provider_plugins), effective_source

    def _fii_fundamentals(self, ticker: str, result: QualityResult) -> dict:
        attempted_at = datetime.now(timezone.utc)
        plugin = None if self._fund_provider is None else dict(self._fund_provider.provider_plugin)
        observation = None
        try:
            self._check_cancel()
            if self._fund_provider is not None:
                observation = self._fund_provider.fund_fundamentals(ticker)
            self._check_cancel()
        except StockSelectionAbandoned:
            raise
        except Exception as exc:
            logger.warning("FII auxiliary provider failed for %s (exception_type=%s)", ticker, type(exc).__name__)
        retrieved_at = datetime.now(timezone.utc)
        entry = {"source": expected_fii_source_url(ticker), "retrieved_at": retrieved_at.isoformat()}

        def attempt_time() -> str:
            reported = _parse_aware_timestamp(observation["attempted_at"]) if observation is not None else None
            same_fund = (
                observation is not None
                and observation["ticker"] == ticker
                and observation["source_url"] in {None, expected_fii_source_url(ticker)}
            )
            if same_fund and reported is not None and reported <= retrieved_at:
                return observation["attempted_at"]
            return attempted_at.isoformat(timespec="seconds")

        fetched_at = _parse_aware_timestamp(observation["fetched_at"]) if observation is not None else None
        if (
            observation is not None
            and valid_fii_observation(observation, ticker)
            and fetched_at is not None
            and fetched_at <= retrieved_at
        ):
            result.valor_patrimonial = observation["valor_patrimonial"]
            result.segmento = validated_optional_display_text(observation["segmento"], "segment")
            result.gestor = validated_optional_display_text(observation["gestor"], "manager")
            result.dy_12m = observation["dy_12m"]
            result.warnings.extend(observation["warnings"])
            return {
                **entry,
                "attempted_at": attempt_time(),
                "source_fetched_at": observation["fetched_at"],
                "sha256": fii_observation_sha256(observation),
                "status": "observed",
                "provider_plugin": plugin,
            }
        attempted_text = attempted_at.isoformat(timespec="seconds")
        if observation is not None and observation["error"] is None:
            logger.warning("FII observation for %s failed the host check (class=source_invalid)", ticker)
        elif observation is not None:
            attempted_text = attempt_time()
        result.warnings.append("FundsExplorer display data unavailable")
        return {
            **entry,
            "attempted_at": attempted_text,
            "source_fetched_at": None,
            "sha256": None,
            "status": "unavailable",
            "provider_plugin": plugin,
        }

    def _screen_single(self, ticker: str) -> QualityResult:
        result = QualityResult(ticker=ticker)
        t: TickerData | None = None
        auxiliary_provenance: dict[str, dict] = {}
        try:
            self._check_cancel()
            t, info, asset_type = self._resolve_ticker(ticker)
            self._check_cancel()

            result.name = security_name_from_info(info, ticker)
            result.currency = _validated_currency(info.get("currency"))
            result.statement_currency = (
                None if asset_type == "etf" else _normalized_statement_currency(info.get("financialCurrency"))
            )
            statements_match_price = result.statement_currency == result.currency
            result.type = asset_type

            result.sector = validated_optional_display_text(info.get("sector"), "sector")
            result.market_cap = (
                None
                if self._data_source == "sharadar" and t.source == "sharadar"
                else _validated_optional_provider_number(info.get("marketCap"), "Market capitalization")
            )
            result.pe_ratio = (
                _validated_optional_provider_number(info.get("trailingPE"), "Trailing P/E")
                if statements_match_price
                else None
            )
            metrics_info = {
                **info,
                "marketCap": result.market_cap if statements_match_price else None,
                "trailingPE": result.pe_ratio,
            }
            if asset_type != "etf" and not statements_match_price:
                result.warnings.append(
                    "Price-based statement metrics are unavailable because statement and price currencies do not match"
                )
            if result.pe_ratio and result.pe_ratio > 0:
                eps_growth = _get_eps_growth(t)
                if eps_growth and eps_growth > 0:
                    result.peg_ratio = round(result.pe_ratio / (eps_growth * 100), 2)
            hist = t.history(period="5d")
            self._check_cancel()
            result.price = _latest_positive_close(hist)

            if asset_type == "etf":
                result.warnings.append("ETFs skipped — no fundamental screening")
                result.f_score = None
                result.f_score_max = None

            elif asset_type == "financial":
                breakdown = compute_fscore_financial(t, metrics_info)
                result.f_score = breakdown.score
                result.f_score_max = breakdown.max_score
                result.f_breakdown = {f.name: getattr(breakdown, f.name) for f in fields(breakdown)}
                try:
                    inc = t.financials
                    bs = t.balance_sheet
                    if inc is not None and not inc.empty and bs is not None and not bs.empty:
                        ni = _get_net_income_value(inc, 0)
                        eq = _safe_get(bs, STOCKHOLDERS_EQUITY_KEY, 0)
                        if eq > 0:
                            result.roe = round(ni / eq, 4)
                except MarketDataFault:
                    raise
                except Exception:
                    pass

            elif asset_type in ("reit", "fii"):
                result.f_score = None
                result.f_score_max = None
                result.warnings.append(
                    "REIT/FII quality score unavailable: provider statements cannot produce Nareit FFO"
                )
                if statements_match_price:
                    try:
                        proxy = _get_earnings_plus_da_window(t, count=1)[0]
                        result.earnings_plus_da_per_share = round(proxy, 4)
                        result.ffo_per_share = result.earnings_plus_da_per_share
                    except ScreeningDataUnavailable:
                        result.warnings.append("NI+D&A proxy unavailable because required statement inputs are missing")
                    result.earnings_plus_da_momentum = _get_ffo_momentum(t, periods=self._sma_periods)
                    result.ffo_momentum = result.earnings_plus_da_momentum
                    if result.earnings_plus_da_momentum is None:
                        result.warnings.append(
                            "NI+D&A momentum unavailable: "
                            f"requires exactly {self._sma_periods} complete aligned annual observations"
                        )
                if asset_type == "fii":
                    auxiliary_provenance["fii_fundamentals"] = self._fii_fundamentals(ticker, result)

                    try:
                        annual_dividend, dividend_growth = calculate_dividend_metrics(t)
                        self._check_cancel()
                        pvs = compute_fii_pvs(
                            result.price,
                            annual_dividend,
                            self._fii_params,
                            beta=info.get("beta"),
                            dividend_growth=dividend_growth,
                        )
                        for k, v in pvs.items():
                            if hasattr(result, k):
                                setattr(result, k, v)
                        if not any(pvs.get(f"pv_{suffix}") is not None for suffix in ("10y", "5y", "damo")):
                            result.warnings.append("FII P/PV unavailable because required model inputs are unavailable")
                    except StockSelectionAbandoned:
                        raise
                    except MarketDataFault:
                        raise
                    except Exception as exc:
                        result.warnings.append("FII P/PV unavailable because required model inputs are unavailable")
                        logger.warning(
                            "FII valuation inputs failed for %s (exception_type=%s)",
                            ticker,
                            type(exc).__name__,
                        )

            else:
                breakdown = compute_fscore_nonfinancial(t, metrics_info)
                result.f_score = breakdown.score
                result.f_score_max = breakdown.max_score
                result.f_breakdown = {f.name: getattr(breakdown, f.name) for f in fields(breakdown)}
                metrics = compute_quality_metrics(t, metrics_info)
                for k, v in metrics.items():
                    if hasattr(result, k):
                        setattr(result, k, v)
                result.quality_score = compute_composite_score(
                    result.f_score,
                    result.f_score_max,
                    metrics,
                )

            if (
                asset_type == "financial"
                and result.quality_score is None
                and result.f_score is not None
                and result.f_score_max
            ):
                result.quality_score = round((result.f_score / result.f_score_max) * 100, 1)

            if asset_type in ("stock", "financial"):
                sma, _, sma_warning = compute_fscore_sma(t, asset_type, metrics_info, sma_periods=self._sma_periods)
                result.f_score_sma = sma
                if sma_warning:
                    result.warnings.append(sma_warning)

            if asset_type != "etf":
                if asset_type not in ("reit", "fii"):
                    result.eps_momentum = _get_eps_momentum(t, periods=self._sma_periods)
                    if result.eps_momentum is None:
                        result.warnings.append(
                            "EPS momentum unavailable: "
                            f"requires exactly {self._sma_periods} complete aligned annual observations"
                        )
                result.price_momentum = _get_price_momentum(t, years=self._sma_periods)
                if result.price_momentum is None:
                    result.warnings.append(
                        "Price momentum unavailable: "
                        f"requires exactly {self._sma_periods * 12} consecutive completed monthly adjusted closes"
                    )

            self._check_cancel()
            if (
                self._data_source == "sharadar"
                and t.source == "sharadar"
                and not _valid_quality_provenance(
                    t.provenance(),
                    ticker,
                    result.type,
                    result.currency,
                    result.statement_currency,
                    analysis_periods=self._sma_periods,
                )
            ):
                raise SourceInvalid("source_observations")
            result.cached_at = datetime.now(timezone.utc).isoformat()

        except StockSelectionAbandoned:
            raise
        except Exception as exc:
            diagnostic_id = uuid.uuid4().hex[:12]
            for field_name in QualityResult.__dataclass_fields__:
                if field_name not in {
                    "ticker",
                    "name",
                    "type",
                    "cached_at",
                    "cache_identity",
                    "warnings",
                    "error",
                    "diagnostic_id",
                }:
                    setattr(result, field_name, None)
            result.error = f"Screening inputs are unavailable. Diagnostic ID: {diagnostic_id}."
            result.diagnostic_id = diagnostic_id
            result.cached_at = datetime.now(timezone.utc).isoformat()
            logger.error(
                "Screening failed for %s (diagnostic_id=%s, exception_type=%s)",
                ticker,
                diagnostic_id,
                type(exc).__name__,
            )
        finally:
            if result.error is None and t is not None and hasattr(t, "provenance"):
                result.data_provenance = t.provenance()
                if auxiliary_provenance:
                    result.data_provenance["auxiliary"] = auxiliary_provenance
            elif t is not None and hasattr(t, "forget_yahoo_observations"):
                t.forget_yahoo_observations()

        return result
