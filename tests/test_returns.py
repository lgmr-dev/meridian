from __future__ import annotations

from datetime import date, timedelta
from itertools import permutations

import pytest

from server.features.strategy.returns import xirr

START = date(2021, 1, 1)


def _annual(amounts: list[float]) -> list[tuple[date, float]]:
    return [(START + timedelta(days=365 * i), amount) for i, amount in enumerate(amounts)]


@pytest.mark.parametrize("principal", [1e-9, 1, 1e12])
@pytest.mark.parametrize("days", [7, 1095])
def test_xirr_is_independent_of_monetary_scale(principal: float, days: int) -> None:
    flows = [(START, -principal), (START + timedelta(days=days), principal * 1.07 ** (days / 365))]

    rate = xirr(flows)

    assert rate == pytest.approx(0.07, rel=0, abs=1e-10)


@pytest.mark.parametrize("closing, expected", [(1100, 10.0), (0.5, -0.995), (0.1, -0.999)])
def test_inclusive_domain(closing: float, expected: float) -> None:
    rate = xirr(_annual([-100, closing]))

    assert rate == pytest.approx(expected, rel=0, abs=1e-10)
    if expected in (-0.999, 10.0):
        assert rate == expected


@pytest.mark.parametrize("closing", [1110, 0.05])
def test_root_outside_domain_is_unavailable(closing: float) -> None:
    assert xirr(_annual([-100, closing])) is None


def test_long_horizon_root_cannot_escape_upper_bound() -> None:
    assert xirr([(START, -100), (START + timedelta(days=8 * 365), 100 * 11.1**8)]) is None


@pytest.mark.parametrize("closing, endpoint", [(1100.00000005, 10.0), (0.099999995, -0.999)])
def test_endpoint_tolerance_window(closing: float, endpoint: float) -> None:
    assert xirr(_annual([-100, closing])) == endpoint


@pytest.mark.parametrize("closing", [1100.000001, 0.0999999])
def test_beyond_endpoint_tolerance_is_unavailable(closing: float) -> None:
    assert xirr(_annual([-100, closing])) is None


def test_two_roots_are_not_selected() -> None:
    flows = [(date(2020, 1, 31), -100), (date(2021, 1, 31), 230), (date(2022, 1, 31), -132)]

    assert -100 + 230 / 1.15 ** (366 / 365) - 132 / 1.15 ** (731 / 365) > 0
    assert -100 + 230 / 2 ** (366 / 365) - 132 / 2 ** (731 / 365) < 0
    assert xirr(flows) is None


@pytest.mark.parametrize("closing, expected", [(132, 0.1), (73.8, -0.1)])
@pytest.mark.parametrize("scale", [1, 1e-11])
def test_running_totals_certify_one_root(closing: float, expected: float, scale: float) -> None:
    rate = xirr(_annual([amount * scale for amount in [-100, 10, -10, closing]]))

    assert rate == pytest.approx(expected, rel=0, abs=1e-10)


@pytest.mark.parametrize("scale", [1, 1e-11])
def test_running_totals_certify_no_root(scale: float) -> None:
    assert xirr(_annual([amount * scale for amount in [-100, 10, -100]])) is None


def test_certified_zero_total_returns_exact_zero() -> None:
    assert xirr(_annual([-100, 10, -10, 100])) == 0.0


def test_backward_totals_cannot_be_omitted() -> None:
    assert xirr(_annual([-12, 31, -15, 2])) is None


def test_running_totals_use_exact_arithmetic() -> None:
    assert xirr(_annual([-1, 1e16, -1e16, 1e16 + 2])) is None


def test_same_day_netting_is_order_independent() -> None:
    closing_day = START + timedelta(days=365)
    flows = [(START, -100), *[(closing_day, amount) for amount in [1e16, -1e16, 10, 110]]]

    rates = [xirr(list(order)) for order in permutations(flows)]

    assert rates[0] == pytest.approx(0.2, rel=0, abs=1e-10)
    assert all(rate == rates[0] for rate in rates)


def test_netting_removes_only_sign_change() -> None:
    assert xirr([(START, -1e-9), (START, 2e-9), (START + timedelta(days=365), 1e-9)]) is None


@pytest.mark.parametrize("amounts", [[], [-100], [0, 0], [100, 110], [-100, -110]])
def test_insufficient_or_one_sided_flows(amounts: list[float]) -> None:
    assert xirr(_annual(amounts)) is None


def test_zero_duration_is_unavailable() -> None:
    assert xirr([(START, -100), (START, 100)]) is None


def test_zero_nets_are_dropped() -> None:
    assert xirr([(START, -100), (START, 100), (START + timedelta(days=365), 110)]) is None


def test_105_year_horizon_does_not_overflow() -> None:
    rate = xirr([(START, -100), (START + timedelta(days=105 * 365), 100 * 1.1**105)])

    assert rate == pytest.approx(0.1, rel=0, abs=1e-10)


@pytest.mark.parametrize("opening, closing, expected", [(2.0**-900, 2.0**900, 3), (2.0**900, 2.0**-900, -0.75)])
def test_half_powers_preserve_normal_terms(opening: float, closing: float, expected: float) -> None:
    rate = xirr([(START, -opening), (START + timedelta(days=900 * 365), closing)])

    assert rate == pytest.approx(expected, rel=0, abs=1e-10)


def test_imprecise_rate_is_unavailable() -> None:
    flows = [
        (START, -1e-12),
        (START + timedelta(days=182499), -100),
        (START + timedelta(days=182500), 100.00002739589426),
    ]

    assert xirr(flows) is None


@pytest.mark.parametrize("principal", [2.0**-901, 2.0**901, 5e-324, 2e307])
def test_unsupported_magnitude_is_unavailable(principal: float) -> None:
    assert xirr(_annual([-principal, principal * 1.1])) is None


@pytest.mark.parametrize("amount", [float("inf"), float("-inf"), float("nan")])
def test_nonfinite_flows_are_unavailable(amount: float) -> None:
    assert xirr(_annual([-100, amount])) is None


def test_same_day_overflow_is_unavailable() -> None:
    assert xirr([(START, -100), (START + timedelta(days=365), 1e308), (START + timedelta(days=365), 1e308)]) is None
