from pathlib import Path
from typing import Literal

from server.platform.lazy import _LazyCallable, _LazyModule


def _load_downloads():
    from server.platform.market_data import downloads

    return downloads


_downloads = _LazyModule(_load_downloads)
download_cpi = _LazyCallable(_downloads, "download_cpi")
download_ticker = _LazyCallable(_downloads, "download_ticker")


def _prepare_strategy_denomination_data(
    data_dir: str,
    denomination: str,
    workflow: Literal["backtest", "optimize", "explore"] = "backtest",
) -> None:
    if denomination == "USD":
        if workflow != "explore":
            download_cpi(data_dir)
        return
    from server.platform.market_data.fx_history import download_fx_history

    download_fx_history(Path(data_dir))
    if workflow != "explore":
        from server.platform.market_data.hicp_history import download_hicp

        download_hicp(Path(data_dir))


def _download_with_progress(
    tickers,
    data_dir,
    data_source,
    provider=None,
    *,
    workflow: Literal["backtest", "optimize"] = "backtest",
    denomination: str = "USD",
):
    total = len(tickers)
    macro = "CPI" if denomination == "USD" else "EUR/USD + HICP"
    yield {"type": "progress", "phase": "download", "ticker": macro, "current": 0, "total": total}
    _prepare_strategy_denomination_data(data_dir, denomination, workflow)
    for i, t in enumerate(tickers):
        yield {"type": "progress", "phase": "download", "ticker": t, "current": i + 1, "total": total}
        download_ticker(t, data_dir, data_source=data_source, provider=provider)
