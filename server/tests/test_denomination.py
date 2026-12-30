import numpy as np
import pandas as pd
import pytest

import server.features.retirement.engine as engine_mod
from server.features.retirement.engine import apply_denomination_transform
from server.platform.market_data.fx_history import fx_monthly_returns


def _month_ends(start: str, periods: int) -> pd.DatetimeIndex:
    return pd.date_range(start, periods=periods, freq="ME")


def _periods(start: str, periods: int) -> pd.PeriodIndex:
    return pd.period_range(start, periods=periods, freq="M")


def test_usd_denomination_returns_unchanged(tmp_path):
    idx = _month_ends("2000-01-31", 3)
    returns = pd.DataFrame({"SPY": [0.01, -0.02, 0.03]}, index=idx)
    cpi = pd.Series([0.001, 0.002, 0.003], index=idx, name="__cpi")

    out_returns, out_cpi = apply_denomination_transform(
        returns,
        cpi,
        "USD",
        str(tmp_path),
        source_currencies={"SPY": "USD"},
    )

    pd.testing.assert_frame_equal(out_returns, returns, check_freq=False)
    pd.testing.assert_series_equal(out_cpi, cpi)


def test_flat_fx_eur_returns_equal_usd_returns(tmp_path, monkeypatch):
    idx = _month_ends("2000-01-31", 12)
    periods = idx.to_period("M")
    returns = pd.DataFrame({"SPY": np.linspace(-0.02, 0.03, len(idx))}, index=idx)
    cpi = pd.Series(np.zeros(len(idx)), index=idx)
    monkeypatch.setattr(engine_mod, "fx_monthly_returns", lambda _data_dir: pd.Series(0.0, index=periods))
    hicp_periods = pd.period_range(periods[0] - 1, periods=len(periods) + 1, freq="M")
    monkeypatch.setattr(engine_mod, "download_hicp", lambda _data_dir: pd.Series(100.0, index=hicp_periods))

    out_returns, _ = apply_denomination_transform(returns, cpi, "EUR", str(tmp_path), source_currencies={"SPY": "USD"})

    pd.testing.assert_frame_equal(out_returns, returns, check_freq=False)


def test_fx_monthly_returns_usd_per_eur_rising_is_negative_for_eur_holder(tmp_path, monkeypatch):
    periods = _periods("2000-01", 2)
    usd_per_eur = pd.Series([1.10, 1.20], index=periods)
    monkeypatch.setattr("server.platform.market_data.fx_history.download_fx_history", lambda _data_dir: usd_per_eur)

    ret = fx_monthly_returns(tmp_path)

    assert ret.index.tolist() == [pd.Period("2000-02", freq="M")]
    assert ret.iloc[0] < 0
    assert ret.iloc[0] == pytest.approx((1.0 / 1.20) / (1.0 / 1.10) - 1.0)


@pytest.mark.parametrize(
    ("levels", "message"),
    [
        (
            pd.Series([1.10, 1.20], index=pd.PeriodIndex(["2000-01", "2000-03"], freq="M")),
            "Missing EUR/USD level at 2000-02",
        ),
        (
            pd.Series([1.10, 1.11, 1.20], index=pd.PeriodIndex(["2000-01", "2000-01", "2000-02"], freq="M")),
            "duplicate monthly level at 2000-01",
        ),
        (
            pd.Series([1.10, 1.20], index=pd.PeriodIndex(["2000-02", "2000-01"], freq="M")),
            "chronological order",
        ),
        (
            pd.Series([1.10, np.nan], index=_periods("2000-01", 2)),
            "Non-finite EUR/USD level at 2000-02",
        ),
        (
            pd.Series([1.10, 0.0], index=_periods("2000-01", 2)),
            "Non-positive EUR/USD level at 2000-02",
        ),
    ],
    ids=["missing-month", "duplicate", "out-of-order", "non-finite", "non-positive"],
)
def test_fx_monthly_returns_rejects_invalid_monthly_levels(tmp_path, monkeypatch, levels, message):
    monkeypatch.setattr("server.platform.market_data.fx_history.download_fx_history", lambda _data_dir: levels)

    with pytest.raises(ValueError, match=message):
        fx_monthly_returns(tmp_path)


def test_usd_gain_offset_by_usd_weakening_is_flat_in_eur(tmp_path, monkeypatch):
    idx = _month_ends("2000-02-29", 1)
    period = idx.to_period("M")
    returns = pd.DataFrame({"SPY": [0.10]}, index=idx)
    cpi = pd.Series([0.0], index=idx)
    fx_ret = pd.Series([(1.0 / 1.10) - 1.0], index=period)
    monkeypatch.setattr(engine_mod, "fx_monthly_returns", lambda _data_dir: fx_ret)
    hicp_periods = pd.period_range(period[0] - 1, periods=2, freq="M")
    monkeypatch.setattr(engine_mod, "download_hicp", lambda _data_dir: pd.Series([100.0, 100.0], index=hicp_periods))

    out_returns, _ = apply_denomination_transform(returns, cpi, "EUR", str(tmp_path), source_currencies={"SPY": "USD"})

    assert out_returns["SPY"].iloc[0] == pytest.approx(0.0, abs=1e-12)


@pytest.mark.parametrize("denomination", ["USD", "EUR"])
def test_strategy_rejects_provider_confirmed_non_usd_source_currency(tmp_path, denomination):
    idx = _month_ends("2000-01-31", 1)
    returns = pd.DataFrame({"NOVO-B.CO": [0.01]}, index=idx)
    cpi = pd.Series([0.0], index=idx)

    with pytest.raises(ValueError, match="NOVO-B\\.CO.*DKK"):
        apply_denomination_transform(
            returns,
            cpi,
            denomination,
            str(tmp_path),
            source_currencies={"NOVO-B.CO": "DKK"},
        )


def test_eur_mode_truncates_to_hicp_coverage(tmp_path, monkeypatch, caplog):
    idx = _month_ends("1995-12-31", 3)
    periods = idx.to_period("M")
    returns = pd.DataFrame({"SPY": [0.01, 0.02, 0.03]}, index=idx)
    cpi = pd.Series([0.0, 0.0, 0.0], index=idx)
    monkeypatch.setattr(engine_mod, "fx_monthly_returns", lambda _data_dir: pd.Series(0.0, index=periods))
    monkeypatch.setattr(
        engine_mod,
        "download_hicp",
        lambda _data_dir: pd.Series([100.0, 101.0], index=_periods("1996-01", 2)),
    )

    with caplog.at_level("WARNING"):
        out_returns, out_cpi = apply_denomination_transform(
            returns, cpi, "EUR", str(tmp_path), source_currencies={"SPY": "USD"}
        )

    assert out_returns.index.min() == pd.Timestamp("1996-02-29")
    assert out_cpi.index.min() == pd.Timestamp("1996-02-29")
    assert engine_mod.EUR_HICP_TRUNCATION_WARNING in caplog.text


def test_eur_mode_rejects_missing_hicp_month(tmp_path, monkeypatch):
    idx = _month_ends("2000-02-29", 3)
    periods = idx.to_period("M")
    returns = pd.DataFrame({"SPY": [0.01, 0.02, 0.03]}, index=idx)
    cpi = pd.Series(np.zeros(len(idx)), index=idx)
    monkeypatch.setattr(engine_mod, "fx_monthly_returns", lambda _data_dir: pd.Series(0.0, index=periods))
    monkeypatch.setattr(
        engine_mod,
        "download_hicp",
        lambda _data_dir: pd.Series([100.0, 101.0, 103.0], index=_periods("2000-01", 4).delete(2)),
    )

    with pytest.raises(ValueError, match="Missing or non-finite HICP level at 2000-03"):
        apply_denomination_transform(returns, cpi, "EUR", str(tmp_path), source_currencies={"SPY": "USD"})


def test_eur_mode_rejects_out_of_order_hicp_months(tmp_path, monkeypatch):
    idx = _month_ends("2000-02-29", 2)
    periods = idx.to_period("M")
    returns = pd.DataFrame({"SPY": [0.01, 0.02]}, index=idx)
    cpi = pd.Series(np.zeros(len(idx)), index=idx)
    monkeypatch.setattr(engine_mod, "fx_monthly_returns", lambda _data_dir: pd.Series(0.0, index=periods))
    monkeypatch.setattr(
        engine_mod,
        "download_hicp",
        lambda _data_dir: pd.Series([100.0, 101.0, 102.0], index=_periods("2000-01", 3)[[0, 2, 1]]),
    )

    with pytest.raises(ValueError, match="chronological order"):
        apply_denomination_transform(returns, cpi, "EUR", str(tmp_path), source_currencies={"SPY": "USD"})


@pytest.mark.parametrize("denomination", ["USD", "EUR"])
def test_strategy_rejects_missing_source_currency_before_transform(tmp_path, denomination):
    idx = _month_ends("2000-01-31", 1)
    returns = pd.DataFrame({"SPY": [0.01]}, index=idx)
    cpi = pd.Series([0.0], index=idx)

    with pytest.raises(ValueError, match="missing currency metadata.*SPY"):
        apply_denomination_transform(returns, cpi, denomination, str(tmp_path))


def test_usd_mode_accepts_punctuation_bearing_ticker_when_provider_confirms_usd(tmp_path):
    idx = _month_ends("2000-01-31", 2)
    returns = pd.DataFrame({"BRK-B": [0.01, 0.02]}, index=idx)
    cpi = pd.Series([0.0, 0.0], index=idx)

    out_returns, out_cpi = apply_denomination_transform(
        returns,
        cpi,
        "USD",
        str(tmp_path),
        source_currencies={"BRK-B": "usd"},
    )

    pd.testing.assert_frame_equal(out_returns, returns, check_freq=False)
    pd.testing.assert_series_equal(out_cpi, cpi)


def test_eur_mode_accepts_punctuation_bearing_ticker_when_provider_confirms_usd(tmp_path, monkeypatch):
    idx = _month_ends("2000-01-31", 2)
    periods = idx.to_period("M")
    returns = pd.DataFrame({"BRK-B": [0.01, 0.02]}, index=idx)
    cpi = pd.Series([0.0, 0.0], index=idx)
    monkeypatch.setattr(engine_mod, "fx_monthly_returns", lambda _data_dir: pd.Series(0.0, index=periods))
    monkeypatch.setattr(
        engine_mod,
        "download_hicp",
        lambda _data_dir: pd.Series([100.0, 100.0, 100.0], index=_periods("1999-12", 3)),
    )

    out_returns, _ = apply_denomination_transform(
        returns,
        cpi,
        "EUR",
        str(tmp_path),
        source_currencies={"BRK-B": "usd"},
    )

    pd.testing.assert_frame_equal(out_returns, returns, check_freq=False)
