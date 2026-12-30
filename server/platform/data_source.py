_VALID_DATA_SOURCES = {"yfinance", "sharadar"}


def _validate_data_source_value(v: str) -> str:
    if v not in _VALID_DATA_SOURCES:
        raise ValueError("data_source must be one of: sharadar, yfinance")
    return v
