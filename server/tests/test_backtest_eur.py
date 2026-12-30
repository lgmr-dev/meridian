import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from server.api import app
from server.platform import runtime
from server.platform.market_data import access as market_access
from server.platform.market_data.downloads import _ticker_csv_write_path, _write_ticker_manifest


def _parse_ndjson(text: str) -> list[dict]:
    return [json.loads(line) for line in text.splitlines() if line.strip()]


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
    _write_price_csv(data_dir, "SPY", spy_returns)

    dates = pd.date_range("1996-01-31", periods=n_months + 1, freq="ME")
    cpi = 100.0 * np.cumprod(np.full(len(dates), 1.002))
    pd.DataFrame({"Date": dates, "CPI": cpi}).to_csv(data_dir / "inflation.csv", index=False)
    return dates[1:].to_period("M")


def _patch_data_and_fred(monkeypatch, tmp_path) -> None:
    periods = _write_synthetic_market(tmp_path)
    fx_returns = pd.Series(0.004 + 0.006 * np.sin(np.arange(len(periods)) / 4.0), index=periods)
    hicp_periods = pd.period_range(periods[0] - 1, periods=len(periods) + 1, freq="M")
    hicp = pd.Series(100.0 * np.cumprod(np.full(len(hicp_periods), 1.0015)), index=hicp_periods)

    ticker_path = Path(_ticker_csv_write_path(str(tmp_path), "SPY", "yfinance"))
    ticker_path.parent.mkdir(parents=True, exist_ok=True)
    ticker_path.write_bytes((tmp_path / "SPY.csv").read_bytes())
    _write_ticker_manifest(str(ticker_path), "SPY", "yfinance", "1990-01-01", "USD")

    inflation_dir = tmp_path / "cache" / "inflation"
    inflation_dir.mkdir(parents=True, exist_ok=True)
    fx_periods = pd.period_range(periods[0] - 1, periods=len(periods) + 1, freq="M")
    eur_per_usd = np.cumprod(np.r_[1.0, 1.0 + fx_returns.to_numpy()])
    pd.DataFrame({"Date": fx_periods.to_timestamp("M"), "USD_PER_EUR": 1.0 / eur_per_usd}).to_csv(
        inflation_dir / "eurusd_month_end_history.csv", index=False
    )
    pd.DataFrame({"Date": hicp_periods.to_timestamp("M"), "HICP": hicp.to_numpy()}).to_csv(
        inflation_dir / "hicp_history.csv", index=False
    )

    monkeypatch.setattr(runtime, "get_data_dir", lambda: str(tmp_path))
    monkeypatch.setattr(market_access, "download_ticker", lambda *args, **kwargs: None)
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: None)


def _publish_ticker_with_currency(data_dir: Path, ticker: str, currency: str) -> None:
    monthly_returns = np.full(180, 0.01)
    _write_price_csv(data_dir, ticker, monthly_returns)
    ticker_path = Path(_ticker_csv_write_path(str(data_dir), ticker, "yfinance"))
    ticker_path.parent.mkdir(parents=True, exist_ok=True)
    ticker_path.write_bytes((data_dir / f"{ticker}.csv").read_bytes())
    _write_ticker_manifest(str(ticker_path), ticker, "yfinance", "1990-01-01", currency)


def _backtest_payload(denomination: str) -> dict:
    return {
        "weights": [{"ticker": "SPY", "weight": 1.0}],
        "initial_amount": 100_000.0,
        "rebalance": "annual",
        "transaction_cost_fixed": 25.0,
        "denomination": denomination,
    }


def test_backtest_eur_returns_finite_stats_and_fx_changes_cagr(tmp_path, monkeypatch):
    _patch_data_and_fred(monkeypatch, tmp_path)

    with TestClient(app) as client:
        usd_resp = client.post("/api/backtest", json=_backtest_payload("USD"))
        eur_resp = client.post("/api/backtest", json=_backtest_payload("EUR"))

    assert usd_resp.status_code == 200
    assert eur_resp.status_code == 200
    usd_done = [m for m in _parse_ndjson(usd_resp.text) if m.get("type") == "done"][0]
    eur_done = [m for m in _parse_ndjson(eur_resp.text) if m.get("type") == "done"][0]

    usd_stats = usd_done["data"]["stats"]
    eur_stats = eur_done["data"]["stats"]
    for key in ("cagr", "sharpe", "max_drawdown"):
        assert key in eur_stats
        assert math.isfinite(eur_stats[key])

    assert eur_stats["cagr"] != usd_stats["cagr"]
    assert usd_done["data"]["transaction_costs"] == eur_done["data"]["transaction_costs"]
    assert eur_done["data"]["transaction_cost_assumptions"] == {
        "spread_pct": 0.001,
        "fixed_per_order": 25.0,
        "fixed_fee_denomination": "EUR",
        "minimum_order_notional": 0.01,
        "initial_purchases_charged": True,
        "terminal_liquidation_charged": False,
    }


@pytest.mark.parametrize(
    ("endpoint", "payload_base", "error_label"),
    [
        (
            "/api/backtest",
            {
                "weights": [{"ticker": "NOVO-B.CO", "weight": 1.0}],
                "initial_amount": 100_000.0,
            },
            "Backtest",
        ),
        (
            "/api/optimize",
            {
                "tickers": ["NOVO-B.CO"],
                "initial_amount": 100_000.0,
            },
            "Optimization",
        ),
    ],
)
def test_strategy_endpoints_reject_provider_confirmed_dkk_prices(
    tmp_path,
    monkeypatch,
    endpoint,
    payload_base,
    error_label,
):
    _patch_data_and_fred(monkeypatch, tmp_path)
    _publish_ticker_with_currency(tmp_path, "NOVO-B.CO", "DKK")
    payload = {**payload_base, "denomination": "EUR"}

    with TestClient(app) as client:
        response = client.post(endpoint, json=payload)

    assert response.status_code == 200
    frames = _parse_ndjson(response.text)
    assert not any(message.get("type") == "done" for message in frames)
    error = next(message for message in frames if message.get("type") == "error")
    assert error["detail"].startswith(f"{error_label} failed unexpectedly (diagnostic ")
    assert error["diagnostic_id"] in error["detail"]
    assert "technical" not in error
    error_text = json.dumps(error)
    assert "NOVO-B.CO" not in error_text
    assert "DKK" not in error_text
