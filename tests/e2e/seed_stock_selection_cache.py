#!/usr/bin/env python3
"""Seed ephemeral, schema-valid Stock Selection cache rows for browser E2E."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from dataclasses import fields
from datetime import UTC, datetime
from pathlib import Path

from server.features.stock_selection.stock_screening import (
    NonFinancialFScore,
    QualityResult,
    _screening_cache_identity,
    _write_cache,
)

SYNTHETIC_ROWS = (
    ("AAPL", "USD", 101.0, 15),
    ("MSFT", "USD", 202.0, 14),
    ("PETR4.SA", "BRL", 38.0, 13),
)


def seed(data_dir: Path) -> None:
    observed_at = datetime.now(UTC).isoformat()
    criteria = [field.name for field in fields(NonFinancialFScore)]
    for ticker, currency, price, score in SYNTHETIC_ROWS:
        observation = {"fixture": "stock-selection-browser", "ticker": ticker, "price": price}
        digest = hashlib.sha256(json.dumps(observation, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        result = QualityResult(
            ticker=ticker,
            name=f"{ticker} synthetic browser fixture",
            type="stock",
            currency=currency,
            statement_currency=currency,
            price=price,
            f_score=score,
            f_score_max=len(criteria),
            f_breakdown={name: int(index < score) for index, name in enumerate(criteria)},
            f_score_sma=float(score),
            cached_at=observed_at,
            data_provenance={
                "provider": "yfinance",
                "ticker": ticker,
                "denominations": {
                    "price_currency": currency,
                    "statement_currency": currency,
                },
                "observations": {
                    key: {
                        "source": "yfinance",
                        "status": "observed",
                        "retrieved_at": observed_at,
                        "sha256": digest,
                        "as_of": observed_at,
                    }
                    for key in ("financials", "balance_sheet", "cashflow", "history")
                },
            },
        )
        identity = _screening_cache_identity(
            ticker,
            "yfinance",
            sma_periods=3,
            fii_params=None,
        )
        _write_cache(str(data_dir), result, "yfinance", identity=identity)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", default=os.environ.get("DATA_DIR", ".container-data"))
    args = parser.parse_args()
    seed(Path(args.data_dir).expanduser().resolve())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
