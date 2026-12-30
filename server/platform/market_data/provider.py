from __future__ import annotations

from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, Protocol

if TYPE_CHECKING:
    import pandas as pd

StatementKind = Literal["income", "balance", "cashflow"]
BUILT_IN_PROVIDER = "yfinance"


class MarketDataFault(Exception):
    def __init__(self, code: str, operation: str, *, status_code: int = 502) -> None:
        super().__init__(f"{operation}: {code}")
        self.code = code
        self.operation = operation
        self.status_code = status_code


class SourceInvalid(MarketDataFault):
    def __init__(self, operation: str) -> None:
        super().__init__("source_invalid", operation)


class ProviderUnavailable(MarketDataFault):
    pass


class SourceUnavailable(Exception):
    def __init__(self, operation: str) -> None:
        super().__init__(f"{operation}: source_unavailable")
        self.operation = operation


@dataclass(frozen=True)
class PriceTable:
    frame: pd.DataFrame
    price_currency: str


class MarketDataProvider(Protocol):
    provider_id: str
    provider_plugin: dict[str, str]

    def statements(self, ticker: str, kind: StatementKind) -> pd.DataFrame: ...

    def dividends(self, ticker: str) -> pd.Series: ...

    def info(self, ticker: str, *, beta: bool) -> dict: ...

    def validate(self, ticker: str) -> dict: ...

    def prices(self, ticker: str, start: str, *, force_refresh: bool) -> PriceTable: ...

    def capture_provenance(self) -> AbstractContextManager[dict[str, dict]]: ...


class FundFundamentalsProvider(Protocol):
    provider_plugin: dict[str, str]

    def fund_fundamentals(self, ticker: str) -> dict: ...
