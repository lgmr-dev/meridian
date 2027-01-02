import hashlib
import json
import logging
import math
import re
import threading
from contextlib import contextmanager
from datetime import UTC, date, datetime

import numpy as np
import pandas as pd

from server.platform.market_data.provider import (
    PriceTable,
    ProviderUnavailable,
    SourceInvalid,
    SourceUnavailable,
    StatementKind,
)
from server.plugins import contract, registry, table
from server.plugins.client import PluginProblem, loads_strict
from server.plugins.errors import PluginError, PluginProtocolError
from server.plugins.host import PluginHost
from server.plugins.service import host as shared_host

logger = logging.getLogger(__name__)

STATEMENT_LABELS: dict[str, tuple[str, ...]] = {
    "income": (
        "Total Revenue",
        "Net Income",
        "Net Income Common Stockholders",
        "Gross Profit",
        "Operating Income",
        "EBITDA",
        "EBIT",
        "Basic EPS",
        "Diluted EPS",
        "Basic Average Shares",
        "Diluted Average Shares",
        "Tax Provision",
        "Pretax Income",
    ),
    "balance": (
        "Total Assets",
        "Stockholders Equity",
        "Total Debt",
        "Long Term Debt",
        "Current Assets",
        "Current Liabilities",
        "Cash And Cash Equivalents",
        "Cash Cash Equivalents And Short Term Investments",
        "Ordinary Shares Number",
        "Other Short Term Investments",
        "Goodwill",
        "Intangible Assets",
    ),
    "cashflow": (
        "Operating Cash Flow",
        "Total Cash From Operating Activities",
        "Capital Expenditure",
        "Free Cash Flow",
        "Depreciation And Amortization",
        "Depreciation Amortization Depletion",
        "Cash Dividends Paid",
        "Net Debt Issuance",
    ),
}
PRICE_COLUMNS = ("Date", "Open", "High", "Low", "Close", "Adj Close", "Volume")
_OPTIONAL_PRICE_COLUMNS = ("Open", "High", "Low", "Volume")
_REQUIRED_PRICE_COLUMNS = ("Close", "Adj Close")
_PRICE_TABLE = tuple(
    (name, "date" if name == "Date" else "decimal", name in _OPTIONAL_PRICE_COLUMNS) for name in PRICE_COLUMNS
)
_INFO_TEXT_FIELDS = (
    "shortName",
    "longName",
    "sector",
    "industry",
    "quoteType",
    "exchange",
    "currency",
    "financialCurrency",
)
_INFO_DECIMAL_FIELDS = ("marketCap", "beta")
_INFO_FIELDS = frozenset({*_INFO_TEXT_FIELDS, *_INFO_DECIMAL_FIELDS, "is_etf", "sharesOutstanding"})
_SF1_INFO_FIELDS = frozenset({"marketCap", "sharesOutstanding"})
_PROVENANCE_KEYS = frozenset({"provider_plugin", "source", "identity", "source_fetched_at", "retrieved_at", "sha256"})
_OBSERVATION_KEYS = frozenset({"source", "identity", "source_fetched_at", "sha256"})
_IDENTITY_HEAD = ("provider", "table", "ticker")
_SHA256 = re.compile(r"[0-9a-f]{64}")
BETA_BENCHMARK = "SPY"
_SHARADAR_PRICE_TABLES = frozenset({"SEP", "SFP"})
_SHARADAR_IDENTITY_KEYS = {
    "TICKERS": {"provider", "table", "ticker"},
    "SF1": {"provider", "table", "ticker", "dimension"},
    "SEP": {"provider", "table", "ticker", "start"},
    "SFP": {"provider", "table", "ticker", "start"},
}
_SOURCE_PROBLEMS = frozenset({"source_unavailable", "source_invalid"})
_SOURCE_PROBLEM_TYPES = {
    **{code: code for code in _SOURCE_PROBLEMS},
    **{f"urn:meridian:market-data:{code}": code for code in _SOURCE_PROBLEMS},
}
MAX_NAME_CHARACTERS = 200
_CURRENCY = re.compile(r"[A-Z]{3}")
_FUND_TEXT_FIELDS = ("ticker", "source_url", "response_url", "provider_ticker", "segmento", "gestor", "error")
_FUND_DECIMAL_FIELDS = ("valor_patrimonial", "p_vp", "dy_12m", "patrimonio_liquido")
_FUND_TIME_FIELDS = ("attempted_at", "fetched_at")
_FUND_FIELDS = frozenset({*_FUND_TEXT_FIELDS, *_FUND_DECIMAL_FIELDS, *_FUND_TIME_FIELDS, "warnings"})
_ANSWER_FIELDS = {
    "statements": frozenset({"table"}),
    "dividends": frozenset({"table"}),
    "info": frozenset({"info"}),
    "validate": frozenset({"valid", "name"}),
    "prices": frozenset({"price_currency", "table"}),
    "fund_fundamentals": _FUND_FIELDS,
}


def provider_plugin(entry: registry.Entry) -> dict[str, str]:
    return {
        "id": entry.id,
        "version": entry.version,
        "contract_version": entry.contract_version,
        "contract_revision": entry.contract_revision,
    }


def _invalid(operation: str, reason: str) -> SourceInvalid:
    logger.warning("Market-data answer of %s rejected: %s", operation, reason)
    return SourceInvalid(contract.operation_path(operation))


def _number(operation: str, value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise _invalid(operation, "a decimal is not finite")
    return number


def _timestamp(operation: str, value: str) -> str:
    seconds, _, fraction = value[:-1].partition(".")
    if fraction[6:].strip("0"):
        raise _invalid(operation, "a timestamp is finer than a microsecond")
    try:
        datetime.fromisoformat(f"{seconds}.{fraction[:6]}+00:00" if fraction else f"{seconds}+00:00")
    except ValueError as exc:
        raise _invalid(operation, "a timestamp is not a calendar time") from exc
    return f"{seconds}.{fraction[:6]}+00:00" if fraction else f"{seconds}+00:00"


def _observation(operation: str, raw: object, tickers: set[str]) -> tuple[str, dict]:
    if not isinstance(raw, dict) or set(raw) != _OBSERVATION_KEYS:
        raise _invalid(operation, "an observation has other keys")
    source, identity_text, fetched, digest = raw["source"], raw["identity"], raw["source_fetched_at"], raw["sha256"]
    if (
        not isinstance(source, str)
        or not source
        or not isinstance(identity_text, str)
        or not isinstance(fetched, str)
        or table.TIMESTAMP.fullmatch(fetched) is None
        or not isinstance(digest, str)
        or _SHA256.fullmatch(digest) is None
    ):
        raise _invalid(operation, "an observation field is malformed")
    try:
        identity = loads_strict(identity_text.encode("utf-8"))
    except (UnicodeEncodeError, ValueError, RecursionError) as exc:
        raise _invalid(operation, "an observation identity is not JSON") from exc
    if not isinstance(identity, dict):
        raise _invalid(operation, "an observation identity is not an object")
    if not isinstance(identity.get("ticker"), str) or identity["ticker"] not in tickers:
        raise _invalid(operation, "an observation identity names another ticker")
    fetched_text = _timestamp(operation, fetched)
    if datetime.fromisoformat(fetched_text) > datetime.now(UTC):
        raise _invalid(operation, "an observation time is in the future")
    ordered = {key: identity[key] for key in _IDENTITY_HEAD if key in identity}
    ordered.update({key: identity[key] for key in sorted(identity) if key not in ordered})
    key = json.dumps(ordered, sort_keys=True, separators=(",", ":"))
    return key, {"source": source, "identity": ordered, "source_fetched_at": fetched_text, "sha256": digest}


def _sharadar_ticker(ticker: str) -> str:
    return ticker.upper().removesuffix(".SA")


def _sharadar_relation(observation: dict) -> tuple[str, str] | None:
    identity = observation["identity"]
    table_name = identity.get("table")
    if (
        not isinstance(table_name, str)
        or set(identity) != _SHARADAR_IDENTITY_KEYS.get(table_name)
        or identity.get("provider") != "sharadar"
        or observation["source"] != f"SHARADAR/{table_name}"
    ):
        return None
    return table_name, identity["ticker"]


def _canonical_sha256(value: object) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _ordered_dates(operation: str, rows: list[list], *, newest_first: bool) -> None:
    dates = [row[0] for row in rows]
    expected = sorted(set(dates), reverse=newest_first)
    if dates != expected:
        raise _invalid(operation, "the dates repeat or are out of order")
    if dates and max(dates) > datetime.now(UTC).date().isoformat():
        raise _invalid(operation, "a date is in the future")


def _decimal_column(operation: str, cells: list, *, integer_rule: bool) -> np.ndarray:
    if integer_rule and all(cell is not None and "." not in cell for cell in cells):
        try:
            return np.array([int(cell) for cell in cells], dtype=np.int64)
        except (OverflowError, ValueError) as exc:
            raise _invalid(operation, "an integer cell is out of range") from exc
    return np.array([np.nan if cell is None else _number(operation, cell) for cell in cells], dtype=float)


class RemoteMarketDataProvider:
    def __init__(self, entry: registry.Entry, *, max_age_hours: int, host: PluginHost | None = None) -> None:
        self.provider_id = entry.binding.get("provider_id")
        self.plugin_id = entry.id
        self.entry_sha256 = entry.entry_sha256
        self.provider_plugin = provider_plugin(entry)
        self._host = host or shared_host
        self._max_age_hours = max_age_hours
        self._capture = threading.local()

    @contextmanager
    def capture_provenance(self):
        capture: dict[str, dict] = {}
        stack = getattr(self._capture, "stack", None)
        if stack is None:
            stack = []
            self._capture.stack = stack
        stack.append(capture)
        try:
            yield capture
        finally:
            stack.pop()

    def _publish(self, observations: dict[str, dict]) -> None:
        for capture in getattr(self._capture, "stack", []):
            for key, observation in observations.items():
                capture[key] = dict(observation)

    def _call(self, operation: str, body: dict) -> tuple[dict, dict[str, dict]]:
        try:
            payload = self._host.call(self.plugin_id, operation, body, entry_sha256=self.entry_sha256)
        except PluginProblem as exc:
            logger.warning("Market-data plug-in %s %s: problem %s", self.plugin_id, operation, exc.code)
            kind = _SOURCE_PROBLEM_TYPES.get(exc.problem_type)
            if (kind is not None or exc.code in _SOURCE_PROBLEMS) and kind != exc.code:
                raise _invalid(operation, "the problem type and code differ") from exc
            if exc.code == "source_unavailable":
                raise SourceUnavailable(contract.operation_path(operation)) from exc
            if exc.code == "source_invalid":
                raise SourceInvalid(contract.operation_path(operation)) from exc
            raise ProviderUnavailable(
                exc.code, contract.operation_path(operation), status_code=422 if exc.http_status == 422 else 502
            ) from exc
        except PluginProtocolError as exc:
            raise _invalid(operation, exc.code) from exc
        except PluginError as exc:
            logger.warning("Market-data plug-in %s %s failed: %s", self.plugin_id, operation, exc.code)
            status = {"registry_changed": 503, "crashed": 502, "unsupported_operation": 503}.get(
                exc.code, exc.status_code
            )
            raise ProviderUnavailable(exc.code, contract.operation_path(operation), status_code=status) from exc
        if not isinstance(payload, dict):
            raise _invalid(operation, "the answer is not an object")
        provenance, observations = payload.get("provenance"), payload.get("observations")
        if not isinstance(provenance, dict) or set(provenance) != _PROVENANCE_KEYS:
            raise _invalid(operation, "the provenance has other keys")
        if provenance["provider_plugin"] != self.provider_plugin:
            raise _invalid(operation, "the provider_plugin differs from the registry entry")
        fetched = provenance["source_fetched_at"]
        if (
            not all(isinstance(provenance[name], str) for name in ("source", "identity", "retrieved_at", "sha256"))
            or _SHA256.fullmatch(provenance["sha256"]) is None
            or table.TIMESTAMP.fullmatch(provenance["retrieved_at"]) is None
            or (fetched is not None and (not isinstance(fetched, str) or table.TIMESTAMP.fullmatch(fetched) is None))
        ):
            raise _invalid(operation, "a provenance field is malformed")
        for timestamp in (provenance["retrieved_at"], fetched):
            if timestamp is not None and datetime.fromisoformat(_timestamp(operation, timestamp)) > datetime.now(UTC):
                raise _invalid(operation, "a provenance time is in the future")
        if not provenance["source"] or not provenance["identity"]:
            raise _invalid(operation, "the provenance source or identity is empty")
        data = {key: value for key, value in payload.items() if key not in {"provenance", "observations"}}
        if set(data) != _ANSWER_FIELDS[operation]:
            raise _invalid(operation, "the answer fields differ from the contract")
        if _canonical_sha256(data) != provenance["sha256"]:
            raise _invalid(operation, "the provenance hash differs from the answer")
        if not isinstance(observations, list):
            raise _invalid(operation, "observations is not a list")
        ticker = body.get("ticker")
        named = {ticker.upper().removesuffix(".SA")}
        if operation == "info" and body.get("beta"):
            named.add(BETA_BENCHMARK)
        decoded = dict(_observation(operation, raw, named) for raw in observations)
        if len(decoded) != len(observations):
            raise _invalid(operation, "an observation identity repeats")
        return payload, decoded

    def _table(self, operation: str, payload: dict, columns: tuple[tuple[str, str, bool], ...]) -> list[list]:
        try:
            decoded = table.decode_table(payload.get("table"))
        except PluginProtocolError as exc:
            raise _invalid(operation, exc.code) from exc
        if tuple((column["name"], column["type"], column["nullable"]) for column in decoded["columns"]) != columns:
            raise _invalid(operation, "the table columns differ from the contract")
        for index, (_name, kind, _nullable) in enumerate(columns):
            for row in decoded["rows"]:
                cell = row[index]
                if cell is None:
                    continue
                if kind == "decimal":
                    _number(operation, cell)
                    continue
                try:
                    date.fromisoformat(cell)
                except ValueError as exc:
                    raise _invalid(operation, "a date is not a calendar date") from exc
        return decoded["rows"]

    def statements(self, ticker: str, kind: StatementKind) -> pd.DataFrame:
        body = {"ticker": ticker, "kind": kind, "max_age_hours": self._max_age_hours}
        try:
            payload, observations = self._call("statements", body)
        except SourceUnavailable:
            return pd.DataFrame()
        labels = STATEMENT_LABELS[kind]
        columns = (("period_end", "date", False), *((label, "decimal", True) for label in labels))
        rows = self._table("statements", payload, columns)
        _ordered_dates("statements", rows, newest_first=True)
        frame = self._statement_frame(rows, labels)
        self._publish(observations)
        return frame

    @staticmethod
    def _statement_frame(rows: list[list], labels: tuple[str, ...]) -> pd.DataFrame:
        if not rows:
            return pd.DataFrame()
        dates = [pd.Timestamp(row[0]) for row in rows]
        data = {
            label: [None if cell is None else float(cell) for cell in (row[i + 1] for row in rows)]
            for i, label in enumerate(labels)
        }
        frame = pd.DataFrame(data, index=dates).T
        frame.columns = dates
        return frame

    def dividends(self, ticker: str) -> pd.Series:
        try:
            payload, observations = self._call("dividends", {"ticker": ticker, "max_age_hours": self._max_age_hours})
        except SourceUnavailable:
            return pd.Series(dtype=float)
        rows = self._table("dividends", payload, (("period_end", "date", False), ("dps", "decimal", True)))
        _ordered_dates("dividends", rows, newest_first=False)
        if not rows:
            series = pd.Series(dtype=float)
        else:
            values = [np.nan if row[1] is None else float(row[1]) for row in rows]
            series = pd.Series(values, index=[pd.Timestamp(row[0]) for row in rows], name="Dividends")
        self._publish(observations)
        return series

    def info(self, ticker: str, *, beta: bool) -> dict:
        body = {"ticker": ticker, "beta": beta, "max_age_hours": self._max_age_hours}
        try:
            payload, observations = self._call("info", body)
        except SourceUnavailable:
            return {}
        raw = payload.get("info")
        if not isinstance(raw, dict) or not set(raw) <= _INFO_FIELDS:
            raise _invalid("info", "info has unknown fields")
        info: dict = {}
        for name, value in raw.items():
            if value is None:
                continue
            if (
                name in _INFO_TEXT_FIELDS
                and isinstance(value, str)
                or name == "sharesOutstanding"
                and isinstance(value, int)
                and not isinstance(value, bool)
            ):
                info[name] = value
            elif name in _INFO_DECIMAL_FIELDS and isinstance(value, str) and table.DECIMAL.fullmatch(value):
                info[name] = _number("info", value)
            elif name != "is_etf" or not isinstance(value, bool):
                raise _invalid("info", f"the info field {name} has the wrong type")
        if (
            self.provider_id == "sharadar"
            and not info.keys().isdisjoint(_SF1_INFO_FIELDS)
            and ("SF1", _sharadar_ticker(ticker))
            not in {_sharadar_relation(observation) for observation in observations.values()}
        ):
            raise _invalid("info", "Sharadar share data without its SF1 observation")
        self._publish(observations)
        return info

    def validate(self, ticker: str) -> dict:
        try:
            payload, observations = self._call("validate", {"ticker": ticker, "max_age_hours": self._max_age_hours})
        except SourceUnavailable:
            return {"valid": False, "name": None}
        valid, name = payload["valid"], payload["name"]
        if not isinstance(valid, bool) or (
            name is not None
            and (
                not isinstance(name, str)
                or not name.strip()
                or len(name) > MAX_NAME_CHARACTERS
                or not name.isprintable()
            )
        ):
            raise _invalid("validate", "valid or name has the wrong type")
        if (
            (valid or name is not None)
            and self.provider_id == "sharadar"
            and ("TICKERS", _sharadar_ticker(ticker))
            not in {_sharadar_relation(observation) for observation in observations.values()}
        ):
            raise _invalid("validate", "a known Sharadar ticker without its TICKERS observation")
        self._publish(observations)
        return {"valid": valid, "name": name}

    def prices(self, ticker: str, start: str, *, force_refresh: bool) -> PriceTable:
        body = {
            "ticker": ticker,
            "start": start,
            "force_refresh": force_refresh,
            "max_age_hours": self._max_age_hours,
        }
        payload, observations = self._call("prices", body)
        currency = payload.get("price_currency")
        if not isinstance(currency, str) or _CURRENCY.fullmatch(currency) is None:
            raise _invalid("prices", "price_currency is not a currency code")
        rows = self._table("prices", payload, _PRICE_TABLE)
        if any(
            column["unit"] not in ((None,) if column["name"] in ("Date", "Volume") else (None, currency))
            for column in payload["table"]["columns"]
        ):
            raise _invalid("prices", "a price unit differs from price_currency")
        if rows:
            try:
                primary = loads_strict(payload["provenance"]["identity"].encode("utf-8"))
            except (UnicodeEncodeError, ValueError, RecursionError) as exc:
                raise _invalid("prices", "the provenance identity of price rows is not JSON") from exc
            if not isinstance(primary, dict) or primary.get("start") != start:
                raise _invalid("prices", "the provenance identity names another start")
            if json.dumps(primary, sort_keys=True, separators=(",", ":")) not in observations:
                raise _invalid("prices", "price rows without an observation of the provenance identity")
            if self.provider_id == "sharadar":
                relations = {_sharadar_relation(observation) for observation in observations.values()}
                ticker_of = primary.get("ticker")
                if (
                    None in relations
                    or primary.get("table") not in _SHARADAR_PRICE_TABLES
                    or len(observations) != 2
                    or relations != {(primary["table"], ticker_of), ("TICKERS", ticker_of)}
                ):
                    raise _invalid("prices", "Sharadar price rows without a price table and a TICKERS observation")
        _ordered_dates("prices", rows, newest_first=False)
        if rows and rows[0][0] < start:
            raise _invalid("prices", "a date is before the requested start")
        frame = pd.DataFrame(index=pd.DatetimeIndex(pd.to_datetime([row[0] for row in rows]), name="Date"))
        cells = {name: [row[index] for row in rows] for index, name in enumerate(PRICE_COLUMNS)}
        for name in _OPTIONAL_PRICE_COLUMNS:
            frame[name] = _decimal_column("prices", cells[name], integer_rule=True)
        for name in _REQUIRED_PRICE_COLUMNS:
            values = _decimal_column("prices", cells[name], integer_rule=False)
            if (values <= 0).any():
                raise _invalid("prices", f"{name} is missing or not positive")
            frame[name] = values
        self._publish(observations)
        return PriceTable(frame=frame, price_currency=currency)

    def fund_fundamentals(self, ticker: str) -> dict:
        payload, _observations = self._call("fund_fundamentals", {"ticker": ticker})
        observation: dict = {}
        for name in _FUND_TEXT_FIELDS:
            value = payload.get(name)
            if value is not None and not isinstance(value, str):
                raise _invalid("fund_fundamentals", f"{name} is not a string")
            observation[name] = value
        for name in _FUND_DECIMAL_FIELDS:
            value = payload.get(name)
            if value is not None and (not isinstance(value, str) or table.DECIMAL.fullmatch(value) is None):
                raise _invalid("fund_fundamentals", f"{name} is not a decimal")
            observation[name] = None if value is None else _number("fund_fundamentals", value)
        for name in _FUND_TIME_FIELDS:
            value = payload.get(name)
            if value is not None and (not isinstance(value, str) or table.TIMESTAMP.fullmatch(value) is None):
                raise _invalid("fund_fundamentals", f"{name} is not a timestamp")
            observation[name] = None if value is None else _timestamp("fund_fundamentals", value)
        warnings = payload.get("warnings")
        if not isinstance(warnings, list) or not all(isinstance(item, str) for item in warnings):
            raise _invalid("fund_fundamentals", "warnings is not a list of strings")
        observation["warnings"] = list(warnings)
        return observation
