from fastapi import HTTPException

from server.platform import runtime
from server.plugins import registry, secrets
from server.plugins.service import host as shared_host

STANDARD_MAX_AGE_HOURS = 168
VALUATION_MAX_AGE_HOURS = 24
FII_BINDING = {"auxiliary": "fii_fundamentals"}


class RegistryUnavailable(RuntimeError):
    pass


def registered_entry(family: str, binding: dict) -> registry.Entry | None:
    snapshot = registry.read_registry()
    if not snapshot.valid:
        raise RegistryUnavailable("the plug-in registry cannot be read")
    for entry in snapshot.entries.values():
        if entry.family == family and entry.binding == binding:
            return entry
    return None


def market_provider(data_source: str, *, max_age_hours: int = STANDARD_MAX_AGE_HOURS):
    if data_source == "yfinance":
        return None
    try:
        entry = registered_entry("market-data", {"provider_id": data_source})
    except RegistryUnavailable as exc:
        raise HTTPException(status_code=503, detail="The plug-in registry cannot be read") from exc
    if entry is None:
        raise HTTPException(status_code=503, detail=f"The {data_source} market-data plug-in is not installed")
    if entry.command is not None:
        try:
            present = secrets.resolve(entry, runtime.get_data_dir())
        except secrets.SecretsFileInvalid as exc:
            raise HTTPException(status_code=500, detail="The secrets file is invalid") from exc
        if set(entry.credentials) - set(present):
            raise HTTPException(
                status_code=422,
                detail=f"data_source={data_source!r} requires a configured API key",
            )
    state = shared_host.ensure_started(entry.id)
    if state != "ready":
        raise HTTPException(
            status_code=502 if state == "crashed" else 503,
            detail=f"The {data_source} market-data plug-in is not ready (state {state})",
        )
    from server.plugins.market_adapter import RemoteMarketDataProvider

    return RemoteMarketDataProvider(entry, max_age_hours=max_age_hours)


def fund_provider():
    try:
        entry = registered_entry("market-data", FII_BINDING)
    except RegistryUnavailable:
        return None
    if entry is None or not entry.confirmed:
        return None
    from server.plugins.market_adapter import RemoteMarketDataProvider

    return RemoteMarketDataProvider(entry, max_age_hours=VALUATION_MAX_AGE_HOURS)
