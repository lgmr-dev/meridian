from __future__ import annotations

import math
from datetime import date

import pandas as pd

from server.platform.market_data.downloads import _read_ticker_manifest, _ticker_csv_path

WINDOW_SESSIONS = 60
METHOD = "median_daily_dollar_volume"


def _unavailable(status: str) -> dict:
    return {"status": status, "value": None, "daily_dollar_volume": None}


def trading_activity_snapshot(data_dir: str, tickers: list[str], provider: str, history_end: str) -> dict:
    """Sharadar SFP split-adjusted close and volume: https://sharadar.com/docs/funds"""
    cutoff = date.fromisoformat(history_end)
    if not 1 <= len(tickers) <= 250 or len(set(tickers)) != len(tickers):
        raise ValueError("Trading activity requires 1–250 unique tickers")
    frames: dict[str, pd.DataFrame] = {}
    observations: dict[str, dict] = {}
    all_dates: set[str] = set()
    for ticker in tickers:
        path = _ticker_csv_path(data_dir, ticker, provider)
        manifest = _read_ticker_manifest(path, ticker, provider)
        if manifest["price_currency"] != "USD":
            raise ValueError("Trading activity requires verified USD prices")
        frame = pd.read_csv(path, dtype={"Close": str, "Volume": str})
        try:
            dates = [date.fromisoformat(value) for value in frame["Date"]]
        except (ValueError, TypeError, KeyError):
            observations[ticker] = _unavailable("invalid_dates")
            continue
        if dates != sorted(set(dates)) or any(day.weekday() >= 5 for day in dates):
            observations[ticker] = _unavailable("invalid_dates")
            continue
        frame.index = [day.isoformat() for day in dates]
        frame = frame.loc[[day <= cutoff for day in dates]]
        frames[ticker] = frame
        all_dates.update(frame.index)

    sessions = sorted(all_dates)[-WINDOW_SESSIONS:]
    for ticker, frame in frames.items():
        if "Volume" not in frame:
            observations[ticker] = _unavailable("missing_volume")
            continue
        if len(sessions) < WINDOW_SESSIONS:
            observations[ticker] = _unavailable("insufficient_history")
            continue
        if not set(sessions).issubset(frame.index):
            observations[ticker] = _unavailable("missing_sessions")
            continue
        rows = frame.loc[sessions]
        volumes = pd.to_numeric(rows["Volume"], errors="coerce").tolist()
        if any(not math.isfinite(value) or value <= 0 for value in volumes):
            observations[ticker] = _unavailable("invalid_volume")
            continue
        closes = pd.to_numeric(rows["Close"], errors="coerce").tolist()
        if any(not math.isfinite(value) or value <= 0 for value in closes):
            observations[ticker] = _unavailable("invalid_prices")
            continue
        values = [float(close * volume) for close, volume in zip(closes, volumes, strict=True)]
        if any(not math.isfinite(value) or value <= 0 for value in values):
            observations[ticker] = _unavailable("invalid_prices")
            continue
        ordered = sorted(values)
        median = ordered[29] / 2 + ordered[30] / 2
        if not math.isfinite(median) or median <= 0:
            observations[ticker] = _unavailable("invalid_prices")
            continue
        observations[ticker] = {"status": "available", "value": median, "daily_dollar_volume": values}
    return {
        "method": METHOD,
        "provider": provider,
        "currency": "USD",
        "window_sessions": WINDOW_SESSIONS,
        "history_end": history_end,
        "as_of": sessions[-1] if sessions else None,
        "sessions": sessions,
        "observations": observations,
    }


def with_trading_representatives(result: dict, snapshot: dict, method: str) -> dict:
    if method == "correlation":
        return {**result, "representative_volume": snapshot}
    if method != "most_traded":
        raise ValueError("Unknown representative method")
    observations = snapshot["observations"]

    def describe(cluster: dict) -> dict:
        available = [ticker for ticker in cluster["tickers"] if observations[ticker]["status"] == "available"]
        winner = min(available, key=lambda ticker: (-observations[ticker]["value"], ticker), default=None)
        return {**cluster, "representative": winner}

    return {
        **result,
        "representative_volume": snapshot,
        "representative_selection": snapshot,
        "clusters": [describe(cluster) for cluster in result["clusters"]],
        "cluster_cuts": {
            key: {**cut, "clusters": [describe(cluster) for cluster in cut["clusters"]]}
            for key, cut in result.get("cluster_cuts", {}).items()
        },
    }
