import hashlib
import json
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from decimal import Decimal

import numpy as np
import pandas as pd

from server.plugins import contract, registry
from server.plugins.client import PluginProblem
from server.plugins.market_adapter import STATEMENT_LABELS, RemoteMarketDataProvider

PLUGIN = {
    "id": "meridian-provider-sharadar",
    "version": "1.0.0-rc.2",
    "contract_version": "1.0.0",
    "contract_revision": contract.FAMILY_CONTRACTS["market-data"].revision,
}
FII_PLUGIN = {**PLUGIN, "id": "meridian-provider-fii", "version": "0.1.1"}

SF1_COLUMNS = {
    "income": (
        "revenue",
        "netinc",
        "netinccmn",
        "gp",
        "opinc",
        "ebitda",
        "ebit",
        "eps",
        "epsdil",
        "shareswa",
        "shareswadil",
        "taxexp",
        "ebt",
    ),
    "balance": (
        "assets",
        "equity",
        "debt",
        "debtnc",
        "assetsc",
        "liabilitiesc",
        "cashneq",
        "cashneq",
        "sharesbas",
        "investmentsc",
        "goodwill",
        "intangibles",
    ),
    "cashflow": ("ncfo", "ncfo", "capex", "fcf", "depamor", "depamor", "ncfdiv", "ncfdebt"),
}
_QUOTE_TYPES = {
    "etf": "ETF",
    "domestic common stock": "EQUITY",
    "domestic common stock primary class": "EQUITY",
    "domestic common stock secondary class": "EQUITY",
    "adr": "EQUITY",
}
BETA_LOOKBACK = pd.DateOffset(years=5, months=2)


def fiscal_year_end(years_before_last: int = 0) -> str:
    return f"{datetime.now(UTC).year - 1 - years_before_last}-12-31"


def decimal_string(value: float) -> str:
    return format(Decimal(repr(float(value))), "f")


def _cell(value: object) -> str | None:
    if value is None:
        return None
    number = float(value)
    return None if not np.isfinite(number) else decimal_string(number)


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def problem(code: str, status: int = 502) -> PluginProblem:
    return PluginProblem(
        {"type": f"urn:meridian:market-data:{code}", "title": code, "status": status, "code": code}, status
    )


def synthetic_prices(ticker: str, start: str) -> list[dict]:
    seed = sum(map(ord, ticker))
    end = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize() - pd.Timedelta(days=1)
    dates = pd.bdate_range(pd.Timestamp(start), end)
    closes = 50 * np.exp(np.cumsum(np.random.default_rng(seed).normal(0.0004, 0.01, len(dates))))
    return [
        {
            "date": date.date().isoformat(),
            "open": close,
            "high": close * 1.01,
            "low": close * 0.99,
            "close": close,
            "closeadj": close * 0.98,
            "volume": 1_000_000 + index,
        }
        for index, (date, close) in enumerate(zip(dates, closes))
    ]


def stock_meta(ticker: str, **changes) -> dict:
    return {
        "ticker": ticker,
        "name": f"{ticker} Synthetic",
        "sector": "Technology",
        "sicindustry": "Services-Prepackaged Software",
        "category": "Domestic Common Stock",
        "exchange": "NASDAQ",
        "currency": "USD",
        "table": "SEP",
        "isdelisted": "N",
        **changes,
    }


def fund_meta(ticker: str, **changes) -> dict:
    return stock_meta(ticker, sector=None, sicindustry=None, category="ETF", table="SFP", **changes)


class MarketFixture:
    def __init__(
        self,
        *,
        sf1: dict[str, list[dict]] | None = None,
        meta: dict[str, dict] | None = None,
        prices: Callable[[str, str], list[dict]] = synthetic_prices,
        beta: dict[str, float] | None = None,
        funds: dict[str, dict] | None = None,
        plugin: dict | None = None,
        fault: Callable[[int, str, dict], Exception | None] | None = None,
        gate: Callable[[str, str], None] | None = None,
    ) -> None:
        self.sf1 = sf1 or {}
        self.meta = meta or {}
        self.prices_of = prices
        self.beta = beta or {}
        self.funds = funds or {}
        self.plugin = dict(plugin or PLUGIN)
        self.fault = fault
        self.gate = gate
        self.calls: list[tuple[str, dict]] = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def entry(self, binding: dict | None = None) -> registry.Entry:
        return registry.Entry(
            id=self.plugin["id"],
            family="market-data",
            binding=binding or {"provider_id": "sharadar"},
            contract_version=self.plugin["contract_version"],
            contract_revision=self.plugin["contract_revision"],
            version=self.plugin["version"],
            command=("/nonexistent/plugin",),
            url=None,
            token_file=None,
            inventory_sha256="0" * 64,
            grants=("plugin_cache",),
            credentials={},
            confirmed=True,
            entry_sha256="0" * 64,
        )

    def provider(self, *, max_age_hours: int = 168, binding: dict | None = None) -> RemoteMarketDataProvider:
        return RemoteMarketDataProvider(self.entry(binding), max_age_hours=max_age_hours, host=self)

    def call(self, plugin_id: str, operation: str, body: dict, *, cancel=None, entry_sha256=None) -> dict:
        with self._lock:
            self.calls.append((operation, dict(body)))
            number = len(self.calls)
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            if self.gate is not None:
                self.gate(operation, body.get("ticker", ""))
            if self.fault is not None:
                failure = self.fault(number, operation, body)
                if failure is not None:
                    raise failure
            return getattr(self, f"_{operation}")(body)
        finally:
            with self._lock:
                self.active -= 1

    def tickers_called(self, operation: str) -> set[str]:
        return {body.get("ticker") for name, body in self.calls if name == operation}

    def operations(self) -> list[str]:
        return [operation for operation, _body in self.calls]

    def _observation(self, table: str, ticker: str, **query) -> dict:
        bare = ticker.upper().removesuffix(".SA")
        identity = {"provider": "sharadar", "table": table, "ticker": bare, **dict(sorted(query.items()))}
        text = json.dumps(identity, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
        return {
            "source": f"SHARADAR/{table}",
            "identity": text,
            "source_fetched_at": _now(),
            "sha256": hashlib.sha256(text.encode()).hexdigest(),
        }

    def _envelope(self, ticker: str, data: dict, observations: list[dict]) -> dict:
        canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()
        provenance = {
            "provider_plugin": dict(self.plugin),
            "source": "sharadar",
            "identity": observations[0]["identity"] if observations else json.dumps({"ticker": ticker}),
            "source_fetched_at": observations[0]["source_fetched_at"] if observations else None,
            "retrieved_at": _now(),
            "sha256": hashlib.sha256(canonical).hexdigest(),
        }
        return {**data, "provenance": provenance, "observations": observations}

    def _meta(self, ticker: str) -> tuple[dict | None, list[dict]]:
        meta = self.meta.get(ticker)
        return meta, ([self._observation("TICKERS", ticker)] if meta is not None else [])

    def _rows(self, ticker: str) -> tuple[list[dict], list[dict]]:
        rows = self.sf1.get(ticker, [])
        return rows, ([self._observation("SF1", ticker, dimension="MRY")] if rows else [])

    def _statements(self, body: dict) -> dict:
        ticker, kind = body["ticker"], body["kind"]
        rows, observations = self._rows(ticker)
        columns = [{"name": "period_end", "type": "date", "unit": None, "nullable": False}] + [
            {"name": label, "type": "decimal", "unit": None, "nullable": True} for label in STATEMENT_LABELS[kind]
        ]
        table_rows = [[row["reportperiod"], *(_cell(row.get(column)) for column in SF1_COLUMNS[kind])] for row in rows]
        return self._envelope(ticker, {"table": {"columns": columns, "rows": table_rows}}, observations)

    def _dividends(self, body: dict) -> dict:
        ticker = body["ticker"]
        rows, observations = self._rows(ticker)
        table_rows = []
        for row in reversed(rows):
            ncfdiv, shares = row.get("ncfdiv"), row.get("shareswa")
            dps = None
            if ncfdiv is not None and shares is not None and float(shares) > 0:
                dps = abs(float(ncfdiv)) / float(shares)
            table_rows.append([row["reportperiod"], _cell(dps)])
        columns = [
            {"name": "period_end", "type": "date", "unit": None, "nullable": False},
            {"name": "dps", "type": "decimal", "unit": None, "nullable": True},
        ]
        return self._envelope(ticker, {"table": {"columns": columns, "rows": table_rows}}, observations)

    def _info(self, body: dict) -> dict:
        ticker = body["ticker"]
        meta, observations = self._meta(ticker)
        meta = meta or {}
        is_fund = "etf" in str(meta.get("category") or "").lower() or str(meta.get("table") or "").upper() == "SFP"
        rows, sf1_observations = ([], []) if is_fund else self._rows(ticker)
        latest = rows[0] if rows else {}
        quote_type = "ETF" if is_fund else _QUOTE_TYPES.get(str(meta.get("category") or "").lower(), "EQUITY")
        name = meta.get("name") or ticker
        info = {
            "shortName": name,
            "longName": name,
            "sector": meta.get("sector"),
            "industry": meta.get("sicindustry"),
            "quoteType": quote_type,
            "exchange": meta.get("exchange"),
            "currency": meta.get("currency"),
            "financialCurrency": None if is_fund else meta.get("currency"),
            "is_etf": is_fund,
            "sharesOutstanding": int(float(latest["sharesbas"])) if latest.get("sharesbas") is not None else None,
            "marketCap": (
                _cell(float(latest["price"]) * float(latest["sharesbas"]))
                if latest.get("price") is not None and latest.get("sharesbas") is not None
                else None
            ),
        }
        if body["beta"]:
            info["beta"] = None
            if quote_type != "ETF" and meta and ticker in self.beta:
                start = (pd.Timestamp.now(tz="UTC") - BETA_LOOKBACK).date().isoformat()
                info["beta"] = _cell(self.beta[ticker])
                observations = observations + [
                    self._observation("SEP", ticker, start=start),
                    self._observation("SFP", "SPY", start=start),
                ]
        return self._envelope(ticker, {"info": info}, observations + sf1_observations)

    def _validate(self, body: dict) -> dict:
        ticker = body["ticker"]
        meta, observations = self._meta(ticker)
        if meta is None:
            return self._envelope(ticker, {"valid": False, "name": None}, observations)
        return self._envelope(
            ticker, {"valid": meta.get("isdelisted") != "Y", "name": meta.get("name") or ticker}, observations
        )

    def _prices(self, body: dict) -> dict:
        ticker, start = body["ticker"], body["start"]
        meta, observations = self._meta(ticker)
        if meta is None or not meta.get("currency"):
            raise problem("source_invalid")
        table = "SFP" if str(meta.get("table")).upper() == "SFP" else "SEP"
        rows = self.prices_of(ticker, start)
        observations = [self._observation(table, ticker, start=start), *observations]
        columns = [{"name": "Date", "type": "date", "unit": None, "nullable": False}] + [
            {
                "name": name,
                "type": "decimal",
                "unit": None if name == "Volume" else meta["currency"],
                "nullable": name not in {"Close", "Adj Close"},
            }
            for name in ("Open", "High", "Low", "Close", "Adj Close", "Volume")
        ]
        table_rows = [
            [
                row["date"],
                _cell(row.get("open")),
                _cell(row.get("high")),
                _cell(row.get("low")),
                _cell(row["close"]),
                _cell(row["closeadj"]),
                None if row.get("volume") is None else str(int(row["volume"])),
            ]
            for row in rows
        ]
        data = {"price_currency": meta["currency"], "table": {"columns": columns, "rows": table_rows}}
        return self._envelope(ticker, data, observations)

    def _fund_fundamentals(self, body: dict) -> dict:
        ticker = body["ticker"]
        fields = self.funds[ticker]
        return self._envelope(ticker, dict(fields), [])


def fund_answer(ticker: str, **changes) -> dict:
    bare = ticker.upper().removesuffix(".SA")
    url = f"https://www.fundsexplorer.com.br/funds/{bare.lower()}"
    now = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "ticker": ticker,
        "source_url": url,
        "response_url": url,
        "provider_ticker": bare,
        "segmento": None,
        "gestor": None,
        "error": None,
        "valor_patrimonial": "166.41",
        "p_vp": None,
        "dy_12m": "0.5",
        "patrimonio_liquido": None,
        "attempted_at": now,
        "fetched_at": now,
        "warnings": [],
        **changes,
    }


def fund_fixture(answers: dict[str, dict], **options) -> MarketFixture:
    return MarketFixture(funds=answers, plugin=FII_PLUGIN, **options)


FII_BINDING = {"auxiliary": "fii_fundamentals"}
