from __future__ import annotations

import math
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta

import numpy as np
import pandas as pd

MIN_ANNUAL_PERIOD_DAYS = 360
MAX_ANNUAL_PERIOD_DAYS = 375
MAX_ANNUAL_REPORT_AGE_MONTHS = 17
BASIC_SHARES_KEY = "Basic Average Shares"
ORDINARY_SHARES_KEY = "Ordinary Shares Number"


class FinancialPeriodError(ValueError):
    pass


def complete_finite_alias_row(
    frame: pd.DataFrame,
    labels: tuple[str, ...],
    *,
    offset: int = 0,
    count: int,
) -> tuple[str, tuple[float, ...]] | None:
    if offset < 0 or count < 1:
        raise ValueError("offset must be non-negative and count must be positive")
    if frame is None or frame.empty or frame.shape[1] < offset + count:
        return None
    for label in labels:
        if label not in frame.index:
            continue
        row = frame.loc[label]
        if not isinstance(row, pd.Series):
            continue
        raw_values = row.iloc[offset : offset + count].tolist()
        if len(raw_values) != count or any(isinstance(value, (bool, np.bool_)) for value in raw_values):
            continue
        try:
            values = tuple(float(value) for value in raw_values)
        except (TypeError, ValueError):
            continue
        if all(math.isfinite(value) for value in values):
            return label, values
    return None


def complete_statement_shares_window(
    income: pd.DataFrame,
    balance_sheet: pd.DataFrame,
    *,
    offset: int = 0,
    count: int,
) -> tuple[float, ...] | None:
    preferred = complete_finite_alias_row(
        income,
        (BASIC_SHARES_KEY,),
        offset=offset,
        count=count,
    )
    if preferred is not None:
        return preferred[1]
    fallback = complete_finite_alias_row(
        balance_sheet,
        (ORDINARY_SHARES_KEY,),
        offset=offset,
        count=count,
    )
    return fallback[1] if fallback is not None else None


def annual_periods_are_consecutive(periods: list[pd.Timestamp]) -> bool:
    if len(periods) < 2:
        return True
    deltas = [(current - previous).days for previous, current in zip(periods, periods[1:])]
    direction = 1 if deltas[0] > 0 else -1
    return all(
        delta * direction > 0 and MIN_ANNUAL_PERIOD_DAYS <= abs(delta) <= MAX_ANNUAL_PERIOD_DAYS for delta in deltas
    )


def elapsed_fiscal_years(start: pd.Timestamp, end: pd.Timestamp) -> float | None:
    elapsed_days = (end - start).days
    nearest_periods = round(elapsed_days / 365.2425)
    if (
        nearest_periods < 1
        or elapsed_days < MIN_ANNUAL_PERIOD_DAYS * nearest_periods
        or elapsed_days > MAX_ANNUAL_PERIOD_DAYS * nearest_periods
    ):
        return None
    return elapsed_days / 365.2425


def finite_alias_row_with_gaps(
    frame: pd.DataFrame,
    labels: tuple[str, ...],
    *,
    minimum_finite: int,
    eligible_indices: set[int] | None = None,
    require_positive: bool = False,
) -> tuple[str, tuple[float | None, ...]] | None:
    if minimum_finite < 1:
        raise ValueError("minimum_finite must be positive")
    if frame is None or frame.empty:
        return None
    for label in labels:
        if label not in frame.index:
            continue
        row = frame.loc[label]
        if not isinstance(row, pd.Series):
            continue
        values: list[float | None] = []
        for raw in row.iloc[: frame.shape[1]]:
            if isinstance(raw, (bool, np.bool_)):
                values.append(None)
                continue
            try:
                value = float(raw)
            except (TypeError, ValueError, OverflowError):
                values.append(None)
                continue
            values.append(value if math.isfinite(value) else None)
        candidate_indices = eligible_indices if eligible_indices is not None else set(range(len(values)))
        qualifying = sum(
            value is not None and (not require_positive or value > 0)
            for index, value in enumerate(values)
            if index in candidate_indices
        )
        if qualifying >= minimum_finite:
            return label, tuple(values)
    return None


def annual_report_is_current(period_end: pd.Timestamp) -> bool:
    limit = period_end + pd.DateOffset(months=MAX_ANNUAL_REPORT_AGE_MONTHS)
    if period_end.is_month_end:
        limit += pd.offsets.MonthEnd(0)
    return datetime.now(UTC).date() <= limit.date()


def chronological_observation_periods(
    values: object,
    label: str,
    *,
    max_age: timedelta | None = None,
) -> pd.DatetimeIndex:
    if not isinstance(values, pd.DatetimeIndex) or values.empty:
        raise FinancialPeriodError(f"{label} has invalid observation timestamps")
    if values.hasnans or values.has_duplicates or not values.is_monotonic_increasing:
        raise FinancialPeriodError(f"{label} observation timestamps are not unique and chronological")
    periods = values.tz_localize(UTC) if values.tz is None else values.tz_convert(UTC)
    observed_at = periods[-1].to_pydatetime()
    now = datetime.now(UTC)
    if observed_at > now:
        raise FinancialPeriodError(f"{label} has a future observation timestamp")
    if max_age is not None and now - observed_at > max_age:
        raise FinancialPeriodError(f"{label} is stale")
    return periods


def statement_periods(frame: pd.DataFrame, label: str) -> list[pd.Timestamp]:
    if frame is None or frame.empty:
        raise FinancialPeriodError(f"{label} is empty")
    periods: list[pd.Timestamp] = []
    for column in frame.columns:
        try:
            period = pd.Timestamp(column)
        except (TypeError, ValueError) as exc:
            raise FinancialPeriodError(f"{label} has an unparseable fiscal period") from exc
        if pd.isna(period):
            raise FinancialPeriodError(f"{label} has an unparseable fiscal period")
        if period.tzinfo is not None:
            period = period.tz_localize(None)
        periods.append(period.normalize())

    if len(set(periods)) != len(periods):
        raise FinancialPeriodError(f"{label} has duplicate annual fiscal periods")
    if any(current >= previous for previous, current in zip(periods, periods[1:])):
        raise FinancialPeriodError(f"{label} fiscal periods are not newest-first")
    future_limit = datetime.now(UTC).replace(tzinfo=None)
    if periods[0] > future_limit:
        raise FinancialPeriodError(f"{label} has a future fiscal period")
    return periods


def require_aligned_annual_periods(frames: Mapping[str, pd.DataFrame], count: int) -> None:
    if count < 1:
        raise ValueError("count must be positive")
    validated = {label: statement_periods(frame, label) for label, frame in frames.items()}
    for label, periods in validated.items():
        if len(periods) < count:
            raise FinancialPeriodError(f"{label} needs {count} annual fiscal periods")
    windows = {label: periods[:count] for label, periods in validated.items()}
    baseline = next(iter(windows.values()))
    if any(periods != baseline for periods in windows.values()):
        raise FinancialPeriodError("financial statements have misaligned fiscal periods")
    if not annual_periods_are_consecutive(baseline):
        raise FinancialPeriodError("financial statements have non-consecutive fiscal periods")


def aligned_annual_prefix_length(
    frames: Mapping[str, pd.DataFrame],
    *,
    maximum: int,
) -> int:
    if maximum < 1:
        raise ValueError("maximum must be positive")
    validated = {label: statement_periods(frame, label) for label, frame in frames.items()}
    limit = min(maximum, *(len(periods) for periods in validated.values()))
    prefix = 0
    previous: pd.Timestamp | None = None
    for index in range(limit):
        values = [periods[index] for periods in validated.values()]
        if any(value != values[0] for value in values[1:]):
            break
        if previous is not None and not annual_periods_are_consecutive([previous, values[0]]):
            break
        previous = values[0]
        prefix += 1
    if prefix == 0:
        raise FinancialPeriodError("financial statements have no aligned current fiscal period")
    return prefix
