from __future__ import annotations

import math
from collections.abc import Iterable
from datetime import date
from fractions import Fraction
from sys import float_info

DAYS_PER_YEAR = 365.0
XIRR_MIN_RATE = -0.999
XIRR_MAX_RATE = 10.0
XIRR_MIN_MAGNITUDE = 2.0**-900
XIRR_MAX_MAGNITUDE = 2.0**900
XIRR_RATE_TOLERANCE = 1e-10


def _sign_changes(values: Iterable[float | Fraction]) -> int:
    changes = 0
    previous = 0
    for value in values:
        if value == 0:
            continue
        sign = 1 if value > 0 else -1
        if previous and sign != previous:
            changes += 1
        previous = sign
    return changes


def _xirr_root_certificate(amounts: list[float]) -> tuple[int, bool]:
    """Norström's criterion, JFQA 7(3), 1972."""
    exact = [Fraction(amount) for amount in amounts]
    forward = []
    total = Fraction(0)
    for amount in exact:
        total += amount
        forward.append(total)
    zero_total = total == 0
    backward = []
    total = Fraction(0)
    for amount in reversed(exact):
        total += amount
        backward.append(total)
    return _sign_changes(forward) + _sign_changes(backward) + int(zero_total), zero_total


def _bisect_single_root(amounts: list[float], days: list[int]) -> float | None:
    """Neumaier (1974) compensated summation."""
    if any(not XIRR_MIN_MAGNITUDE <= abs(amount) <= XIRR_MAX_MAGNITUDE for amount in amounts):
        return None
    last_day = days[-1]

    def sign_at(rate: float) -> int | None:
        base = 1 + rate
        shift = last_day if base < 1 else 0
        log_base = abs(math.log(base))
        total = 0.0
        compensation = 0.0
        magnitude = 0.0
        term_error = 0.0
        for amount, day in zip(amounts, days):
            exponent = (shift - day) / DAYS_PER_YEAR
            try:
                half_power = base ** (exponent / 2)
            except OverflowError:
                return None
            term = amount * half_power * half_power
            next_total = total + term
            compensation += total - next_total + term if abs(total) >= abs(term) else term - next_total + total
            total = next_total
            magnitude += abs(term)
            term_error += (4 + abs(exponent) * (1 + log_base)) * abs(term)
        value = total + compensation
        error_bound = (
            float_info.epsilon * (abs(value) + term_error)
            + 4 * len(amounts) * float_info.epsilon * float_info.epsilon * magnitude
        )
        if not math.isfinite(value) or not math.isfinite(error_bound):
            return None
        if abs(value) <= error_bound:
            return 0
        return 1 if value > 0 else -1

    def tolerance(rate: float) -> float:
        return XIRR_RATE_TOLERANCE * max(1, abs(rate))

    def endpoint_sign(rate: float) -> int | str | None:
        sign = sign_at(rate)
        if sign != 0:
            return sign
        below = sign_at(rate - tolerance(rate))
        above = sign_at(rate + tolerance(rate))
        if below is None or above is None:
            return None
        if below == 0 or above == 0:
            return "imprecise"
        return below if below == above else "root"

    lo, hi = XIRR_MIN_RATE, XIRR_MAX_RATE
    lo_sign, hi_sign = endpoint_sign(lo), endpoint_sign(hi)
    if lo_sign is None or hi_sign is None or lo_sign == "imprecise" or hi_sign == "imprecise":
        return None
    if lo_sign == "root":
        return lo
    if hi_sign == "root":
        return hi
    if lo_sign == hi_sign:
        outside_lo = sign_at(lo - tolerance(lo))
        outside_hi = sign_at(hi + tolerance(hi))
        if outside_lo is None or outside_hi is None or outside_lo == 0 or outside_hi == 0:
            return None
        if outside_lo != lo_sign:
            return lo
        if outside_hi != hi_sign:
            return hi
        return None

    while hi - lo > float_info.epsilon * max(1, abs(lo), abs(hi)):
        mid = 0.5 * (lo + hi)
        if mid <= lo or mid >= hi:
            break
        mid_sign = sign_at(mid)
        if mid_sign is None:
            return None
        if mid_sign != 0:
            if mid_sign == lo_sign:
                lo = mid
            else:
                hi = mid
            continue
        left, right = max(lo, mid - tolerance(mid)), min(hi, mid + tolerance(mid))
        left_sign = lo_sign if left == lo else sign_at(left)
        right_sign = hi_sign if right == hi else sign_at(right)
        if left_sign is None or right_sign is None or left_sign == 0 or right_sign == 0:
            return None
        if left_sign != right_sign:
            return mid
        if left_sign == lo_sign:
            lo = right
        else:
            hi = left
    return 0.5 * (lo + hi)


def xirr(flows: list[tuple[date, float]]) -> float | None:
    """Descartes' rule of signs; Excel XIRR sign convention."""
    if not flows or len(flows) < 2:
        return None
    grouped: dict[int, list[float]] = {}
    for day, amount in flows:
        if not isinstance(day, date) or not math.isfinite(amount):
            return None
        grouped.setdefault(day.toordinal(), []).append(amount)
    canonical = []
    for day, day_amounts in sorted(grouped.items()):
        try:
            amount = math.fsum(sorted(day_amounts, key=lambda value: (abs(value), value)))
        except OverflowError:
            return None
        if not math.isfinite(amount):
            return None
        if amount != 0:
            canonical.append((day, amount))
    if len(canonical) < 2:
        return None
    amounts = [amount for _, amount in canonical]
    sign_changes = _sign_changes(amounts)
    if sign_changes == 0:
        return None
    if sign_changes > 1:
        bound, zero_total = _xirr_root_certificate(amounts)
        if bound != 1:
            return None
        if zero_total:
            return 0.0
    days = [day - canonical[0][0] for day, _ in canonical]
    return _bisect_single_root(amounts, days)
