def validate_ticker(
    ticker: str,
    data_source: str = "yfinance",
    provider=None,
) -> dict:
    ticker = ticker.upper().strip()
    from server.features.stock_selection.valuation import detect_asset_type, is_brazilian_fii_candidate

    is_brazilian_candidate = is_brazilian_fii_candidate(ticker)

    if data_source != "yfinance" and provider is not None and not is_brazilian_candidate:
        return provider.validate(ticker)

    try:
        import yfinance as yf
    except ImportError:
        return {"valid": False, "name": None, "error": "yfinance not installed"}
    from server.stock_selection_contract import yfinance_provider_ticker

    try:
        t = yf.Ticker(yfinance_provider_ticker(ticker))
        try:
            info = t.info or {}
        except Exception:
            info = {}
        if is_brazilian_candidate:
            asset_type = detect_asset_type(ticker, info)
            allowed_types = {"fii"} if data_source == "sharadar" else {"fii", "etf"}
            if asset_type not in allowed_types:
                return {"valid": False, "name": None}
        hist = t.history(period="5d")
        if hist.empty:
            return {"valid": False, "name": None}
        info_name = info.get("shortName") or info.get("longName")
        return {"valid": True, "name": info_name}
    except Exception:
        return {"valid": False, "name": None}
