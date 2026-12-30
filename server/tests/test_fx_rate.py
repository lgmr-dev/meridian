import sys
import types
from datetime import date, timedelta

import pandas as pd
import pytest

from server.platform.market_data.downloads import _select_as_of_close, fetch_fx_rate


def _hist(rows):
    idx = pd.to_datetime([d for d, _ in rows])
    return pd.DataFrame({"Close": [c for _, c in rows]}, index=idx)


class TestSelectAsOfClose:
    def test_weekend_resolves_to_last_business_day(self):
        hist = _hist([("2024-06-13", 5.40), ("2024-06-14", 5.42), ("2024-06-17", 5.45)])
        picked = _select_as_of_close(hist, date(2024, 6, 15))
        assert picked is not None
        rate, dt = picked
        assert rate == 5.42
        assert dt == "2024-06-14"

    def test_exact_trading_day(self):
        hist = _hist([("2024-06-13", 5.40), ("2024-06-14", 5.42)])
        rate, dt = _select_as_of_close(hist, date(2024, 6, 14))
        assert rate == 5.42
        assert dt == "2024-06-14"

    def test_before_all_data_returns_none(self):
        hist = _hist([("2024-06-13", 5.40)])
        assert _select_as_of_close(hist, date(2024, 6, 1)) is None

    def test_empty_or_none_returns_none(self):
        assert _select_as_of_close(_hist([]), date(2024, 6, 14)) is None
        assert _select_as_of_close(None, date(2024, 6, 14)) is None

    def test_skips_non_finite_closes(self):
        hist = _hist([("2024-06-13", 5.40), ("2024-06-14", float("nan"))])
        rate, dt = _select_as_of_close(hist, date(2024, 6, 14))
        assert rate == 5.40
        assert dt == "2024-06-13"

    @pytest.mark.parametrize("invalid_rate", [0.0, -0.25])
    def test_skips_non_positive_closes(self, invalid_rate):
        hist = _hist([("2024-06-13", 5.40), ("2024-06-14", invalid_rate)])
        rate, dt = _select_as_of_close(hist, date(2024, 6, 14))
        assert rate == 5.40
        assert dt == "2024-06-13"

    @pytest.mark.parametrize("invalid_rate", [float("inf"), 0.0])
    def test_all_invalid_rates_return_none(self, invalid_rate):
        hist = _hist([("2024-06-14", invalid_rate)])
        assert _select_as_of_close(hist, date(2024, 6, 14)) is None


class TestFetchFxRateAsOf:
    def test_same_currency_stamps_the_as_of_date(self):
        res = fetch_fx_rate("EUR", "EUR", as_of="2024-06-15")
        assert res["valid"] is True
        assert res["rate"] == 1.0
        assert res["date"] == "2024-06-15"

    def test_future_as_of_clamps_to_latest_close(self, monkeypatch):
        today = date.today()
        latest = today - timedelta(days=1)
        rows = [(latest.isoformat(), 1.08)]

        class FakeTicker:
            def history(self, start=None, end=None, period=None):
                return _hist(rows)

        monkeypatch.setitem(
            sys.modules,
            "yfinance",
            types.SimpleNamespace(Ticker=lambda _: FakeTicker()),
        )

        res = fetch_fx_rate("EUR", "USD", as_of=(today + timedelta(days=30)).isoformat())

        assert res == {"valid": True, "rate": 1.08, "date": latest.isoformat()}

    def test_as_of_widens_beyond_ten_day_gap(self, monkeypatch):
        target = date(2024, 6, 30)
        prior = target - timedelta(days=20)
        rows = [(prior.isoformat(), 5.25)]
        calls = []

        class FakeTicker:
            def history(self, start=None, end=None, period=None):
                calls.append((start, end))
                start_day = date.fromisoformat(start)
                end_day = date.fromisoformat(end)
                filtered = [(d, close) for d, close in rows if start_day <= date.fromisoformat(d) < end_day]
                return _hist(filtered)

        monkeypatch.setitem(
            sys.modules,
            "yfinance",
            types.SimpleNamespace(Ticker=lambda _: FakeTicker()),
        )

        res = fetch_fx_rate("EUR", "BRL", as_of=target.isoformat())

        assert res == {"valid": True, "rate": 5.25, "date": prior.isoformat()}
        assert len(calls) >= 2

    def test_preserves_low_unit_historical_rate_precision(self, monkeypatch):
        target = date(2024, 6, 14)
        precise_rate = 0.000061234567

        class FakeTicker:
            def history(self, start=None, end=None, period=None):
                return _hist([(target.isoformat(), precise_rate)])

        monkeypatch.setitem(
            sys.modules,
            "yfinance",
            types.SimpleNamespace(Ticker=lambda _: FakeTicker()),
        )

        res = fetch_fx_rate("JPY", "EUR", as_of=target.isoformat())

        assert res == {"valid": True, "rate": precise_rate, "date": target.isoformat()}

    def test_preserves_low_unit_latest_rate_precision(self, monkeypatch):
        precise_rate = 0.000061234567

        class FakeTicker:
            def history(self, start=None, end=None, period=None):
                return _hist([("2024-06-14", precise_rate)])

        monkeypatch.setitem(
            sys.modules,
            "yfinance",
            types.SimpleNamespace(Ticker=lambda _: FakeTicker()),
        )

        res = fetch_fx_rate("JPY", "EUR")

        assert res == {"valid": True, "rate": precise_rate, "date": "2024-06-14"}

    @pytest.mark.parametrize("invalid_rate", [float("nan"), float("inf"), 0.0, -0.25])
    def test_latest_invalid_rate_is_sanitized_unavailable(self, monkeypatch, invalid_rate):
        class FakeTicker:
            def history(self, start=None, end=None, period=None):
                return _hist([("2024-06-14", invalid_rate)])

        monkeypatch.setitem(
            sys.modules,
            "yfinance",
            types.SimpleNamespace(Ticker=lambda _: FakeTicker()),
        )

        res = fetch_fx_rate("EUR", "BRL")

        assert res == {
            "valid": False,
            "error_code": "provider_unavailable",
            "error": "FX rate provider is unavailable. Retry later.",
        }

    @pytest.mark.parametrize("invalid_rate", [float("nan"), 0.0])
    def test_as_of_invalid_rate_is_sanitized_unavailable(self, monkeypatch, invalid_rate):
        class FakeTicker:
            def history(self, start=None, end=None, period=None):
                return _hist([("2024-06-14", invalid_rate)])

        monkeypatch.setitem(
            sys.modules,
            "yfinance",
            types.SimpleNamespace(Ticker=lambda _: FakeTicker()),
        )

        res = fetch_fx_rate("EUR", "BRL", as_of="2024-06-14")

        assert res == {
            "valid": False,
            "error_code": "provider_unavailable",
            "error": "FX rate provider is unavailable. Retry later.",
        }
