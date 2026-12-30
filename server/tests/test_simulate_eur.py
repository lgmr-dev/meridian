import numpy as np
import pandas as pd
from fastapi.testclient import TestClient

import server.features.retirement.engine as engine_mod
from server.api import app
from server.platform import runtime
from server.platform.market_data import access as market_access
from server.platform.market_data.downloads import _ticker_csv_write_path, _write_ticker_manifest


def _write_price_csv(data_dir, ticker: str, monthly_returns: np.ndarray) -> None:
    dates = pd.date_range("1996-01-31", periods=len(monthly_returns) + 1, freq="ME")
    close = 100.0 * np.cumprod(np.r_[1.0, 1.0 + monthly_returns])
    pd.DataFrame({"Date": dates, "Close": close, "Adj Close": close, "Dividends": 0.0}).to_csv(
        data_dir / f"{ticker}.csv", index=False
    )


def _write_synthetic_market(data_dir) -> pd.PeriodIndex:
    n_months = 180
    x = np.arange(n_months)
    spy_returns = 0.006 + 0.025 * np.sin(x / 5.0)
    tlt_returns = 0.002 + 0.010 * np.cos(x / 7.0)
    _write_price_csv(data_dir, "SPY", spy_returns)
    _write_price_csv(data_dir, "TLT", tlt_returns)

    dates = pd.date_range("1996-01-31", periods=n_months + 1, freq="ME")
    cpi = 100.0 * np.cumprod(np.full(len(dates), 1.002))
    pd.DataFrame({"Date": dates, "CPI": cpi}).to_csv(data_dir / "inflation.csv", index=False)
    return dates[1:].to_period("M")


def _patch_data_and_fred(monkeypatch, tmp_path) -> None:
    periods = _write_synthetic_market(tmp_path)
    fx_returns = pd.Series(0.004 + 0.006 * np.sin(np.arange(len(periods)) / 4.0), index=periods)
    hicp = pd.Series(100.0 * np.cumprod(np.full(len(periods), 1.0015)), index=periods)

    for ticker in ("SPY", "TLT"):
        ticker_path = _ticker_csv_write_path(str(tmp_path), ticker, "yfinance")
        pd.read_csv(tmp_path / f"{ticker}.csv").to_csv(ticker_path, index=False)
        _write_ticker_manifest(ticker_path, ticker, "yfinance", "1990-01-01", "USD")

    monkeypatch.setattr(runtime, "get_data_dir", lambda: str(tmp_path))
    monkeypatch.setattr(market_access, "download_ticker", lambda *args, **kwargs: None)
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: None)
    monkeypatch.setattr(engine_mod, "fx_monthly_returns", lambda _data_dir: fx_returns)
    monkeypatch.setattr(engine_mod, "download_hicp", lambda _data_dir: hicp)


def _simulate_payload(denomination: str) -> dict:
    return {
        "tickers": ["SPY", "TLT"],
        "initial_wealth": 100_000.0,
        "simulation_years": 5,
        "display_years": 5,
        "n_simulations": 50,
        "block_min_months": 1,
        "block_max_months": 3,
        "denomination": denomination,
        "seed": 123,
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 0.6}, {"ticker": "TLT", "weight": 0.4}],
            "end_weights": [{"ticker": "SPY", "weight": 0.6}, {"ticker": "TLT", "weight": 0.4}],
            "glide_years": 0,
        },
    }


def test_simulate_usd_and_eur_modes_return_standard_shape_with_fx_effect(tmp_path, monkeypatch):
    _patch_data_and_fred(monkeypatch, tmp_path)

    with TestClient(app) as client:
        usd_resp = client.post("/api/simulate", json=_simulate_payload("USD"))
        eur_resp = client.post("/api/simulate", json=_simulate_payload("EUR"))

    assert usd_resp.status_code == 200
    assert eur_resp.status_code == 200
    usd = usd_resp.json()
    eur = eur_resp.json()
    for data in (usd, eur):
        assert "percentiles" in data
        assert "ruin_rate" in data
        assert "survival" in data
        assert "p50" in data["percentiles"]

    assert eur["percentiles"]["p50"][-1] != usd["percentiles"]["p50"][-1]


def test_simulate_eur_never_downloads_or_loads_us_cpi(tmp_path, monkeypatch):
    _patch_data_and_fred(monkeypatch, tmp_path)
    (tmp_path / "inflation.csv").unlink()
    monkeypatch.setattr(
        market_access,
        "download_cpi",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("EUR simulation requested US CPI")),
    )

    with TestClient(app) as client:
        response = client.post("/api/simulate", json=_simulate_payload("EUR"))

    assert response.status_code == 200
    assert "p50" in response.json()["percentiles"]
