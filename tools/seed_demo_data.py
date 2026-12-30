#!/usr/bin/env python3
"""Generate deterministic synthetic Meridian data for container onboarding."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
import stat
import sys
import uuid
from calendar import monthrange
from datetime import UTC, datetime
from pathlib import Path

NOW = "2026-06-04T00:00:00.000000+00:00"
DEVICE_ID = "demo-seed"
DEMO_CONFIG_NAMES = (
    "retirement",
    "realestate",
    "backtest",
    "optimize",
    "explore",
    "stockselection",
    "networth",
    "budget-catalog-preview",
    "tax",
    "visibleTabs",
    "dataSource",
)
BUDGET_NAME = "budget-catalog-preview"
BUDGET_RECEIPT = f"{BUDGET_NAME}.identity.json"

DEMO_STRATEGY_TICKERS = (
    "SPY",
    "IVV",
    "VOO",
    "VTI",
    "QQQ",
    "VUG",
    "VTV",
    "MGK",
    "SCHG",
    "SCHD",
    "RSP",
    "IWB",
    "IWF",
    "IWD",
    "AGG",
    "GLD",
    "EFA",
)
DEMO_STRATEGY_SHORT_TICKER = "SCHD"


def with_meta(value, version: int) -> dict:
    meta = {
        "deviceId": DEVICE_ID,
        "writtenAt": NOW,
        "version": version,
    }
    if isinstance(value, dict):
        return {**value, "_meta": meta}
    return {"value": value, "_meta": meta}


def monthly_values(amount: float) -> list[float]:
    return [amount for _ in range(12)]


def month_ends(start_year: int, start_month: int, end_year: int, end_month: int) -> list[str]:
    dates = []
    year, month = start_year, start_month
    while (year, month) <= (end_year, end_month):
        dates.append(f"{year:04d}-{month:02d}-{monthrange(year, month)[1]:02d}")
        if month == 12:
            year, month = year + 1, 1
        else:
            month += 1
    return dates


def _write_csv(path: Path, header: list[str], rows: list[list[object]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(rows)


def strategy_market_files(data_dir: Path) -> list[Path]:
    ticker_dir = data_dir / "cache" / "yahoo"
    inflation_dir = data_dir / "cache" / "inflation"
    ticker_files = [ticker_dir / f"{ticker}.csv" for ticker in DEMO_STRATEGY_TICKERS]
    manifest_files = [Path(f"{path}.manifest.json") for path in ticker_files]
    return [
        *ticker_files,
        *manifest_files,
        *(
            data_dir / "cache" / "etf-share-assets" / "vanguard_comparison" / f"{ticker}.json"
            for ticker in DEMO_STRATEGY_TICKERS
        ),
        inflation_dir / "inflation.csv",
        inflation_dir / "eurusd_month_end_history.csv",
        inflation_dir / "hicp_history.csv",
        data_dir / "cache" / "fx" / "latest.json",
    ]


def seed_strategy_market_data(data_dir: Path, force: bool) -> tuple[list[Path], list[Path]]:
    written: list[Path] = []
    skipped: list[Path] = []
    full_dates = month_ends(2000, 1, 2026, 6)
    short_dates = month_ends(2006, 7, 2026, 6)
    ticker_dir = data_dir / "cache" / "yahoo"

    for ticker_index, ticker in enumerate(DEMO_STRATEGY_TICKERS):
        path = ticker_dir / f"{ticker}.csv"
        manifest_path = Path(f"{path}.manifest.json")
        if (path.exists() or manifest_path.exists()) and not force:
            skipped.extend(candidate for candidate in (path, manifest_path) if candidate.exists())
            continue
        dates = short_dates if ticker == DEMO_STRATEGY_SHORT_TICKER else full_dates
        level = 70.0 + ticker_index * 3.0
        rows = []
        for month_index, date in enumerate(dates):
            monthly_return = (
                0.004
                + 0.012 * math.sin((month_index + 1) * (ticker_index + 2) * 0.071)
                + 0.006 * math.cos((month_index + 3) * (ticker_index + 5) * 0.043)
            )
            level *= 1.0 + monthly_return
            published = f"{level:.6f}"
            year, month, _day = map(int, date.split("-"))
            for day in range(1, monthrange(year, month)[1] + 1):
                session = datetime(year, month, day)
                if session.weekday() < 5:
                    rows.append([session.date().isoformat(), published, published, (ticker_index + 1) * 100_000, 0.0])
        _write_csv(path, ["Date", "Close", "Adj Close", "Volume", "Dividends"], rows)
        manifest = {
            "schema_version": 2,
            "ticker": ticker,
            "data_source": "yfinance",
            "requested_start": "1990-01-01",
            "price_currency": "USD",
            "csv_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }
        manifest_path.write_text(json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n")
        written.extend((path, manifest_path))

    inflation_dir = data_dir / "cache" / "inflation"
    macro_specs = (
        (
            inflation_dir / "inflation.csv",
            ["Date", "CPI"],
            [[date, f"{100.0 * (1.0018**index):.6f}"] for index, date in enumerate(month_ends(2000, 1, 2025, 9))],
        ),
        (
            inflation_dir / "eurusd_month_end_history.csv",
            ["Date", "USD_PER_EUR"],
            [[date, f"{1.12 + 0.08 * math.sin(index * 0.061):.6f}"] for index, date in enumerate(full_dates)],
        ),
        (
            inflation_dir / "hicp_history.csv",
            ["Date", "HICP"],
            [[date, f"{90.0 * (1.0017**index):.6f}"] for index, date in enumerate(full_dates)],
        ),
    )
    for path, header, rows in macro_specs:
        if path.exists() and not force:
            skipped.append(path)
            continue
        _write_csv(path, header, rows)
        written.append(path)

    fx_path = data_dir / "cache" / "fx" / "latest.json"
    if fx_path.exists() and not force:
        skipped.append(fx_path)
    else:
        fx_path.parent.mkdir(parents=True, exist_ok=True)
        fx_path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "source": "synthetic_demo",
                    "as_of": NOW.split("T", 1)[0],
                    "rates": {"BRL/EUR": 0.17, "USD/EUR": 0.92},
                },
                sort_keys=True,
                separators=(",", ":"),
            )
            + "\n"
        )
        written.append(fx_path)

    return written, skipped


def demo_configs() -> dict[str, dict]:
    retirement = {
        "schemaVersion": 1,
        "initialWealth": 425000,
        "simulationYears": 25,
        "displayYears": 25,
        "nSims": 500,
        "seed": 42,
        "orderCostPct": 0.02,
        "glide": {
            "startWeights": [
                {"ticker": "SPY", "weight": 0.55},
                {"ticker": "AGG", "weight": 0.25},
                {"ticker": "GLD", "weight": 0.2},
            ],
            "endWeights": [
                {"ticker": "SPY", "weight": 0.45},
                {"ticker": "AGG", "weight": 0.35},
                {"ticker": "GLD", "weight": 0.2},
            ],
            "glideYears": 15,
        },
        "savings": {"monthlyContribution": 2500, "startYear": 0},
        "retirement": {"method": "fixed_real", "monthlyWithdrawal": 3600, "startYear": 12},
    }

    realestate = {
        "countries": ["de", "br"],
        "initialEquity": 425000,
        "holdingYears": 20,
        "baseCurrency": "EUR",
        "usage": "primary",
        "de": {"propertyPrice": 520000, "monthlyRent": 1650},
        "br": {"propertyPrice": 950000, "monthlyRent": 4200, "closingCosts": {"brokerPct": 0}},
    }

    portfolio_weights = [
        {"ticker": "SPY", "weight": 0.55},
        {"ticker": "AGG", "weight": 0.25},
        {"ticker": "GLD", "weight": 0.2},
        {"ticker": "EFA", "weight": 0.0},
    ]
    backtest = {
        "initialAmount": 425000,
        "weights": portfolio_weights,
        "rebalance": "annual",
        "cashflow": {"mode": "contribute", "monthlyAmount": 2000, "inflationAdjust": True},
        "rollingWindows": [36, 60],
        "transactionCostFixed": 3,
        "rebalanceThreshold": 5,
        "riskFreeRate": 4,
        "riskFreeRateEur": 2,
    }
    optimize = {
        "tickers": [
            {"ticker": "SPY", "minWeight": 20, "maxWeight": 70, "group": "Equity"},
            {"ticker": "EFA", "minWeight": 0, "maxWeight": 35, "group": "Equity"},
            {"ticker": "AGG", "minWeight": 10, "maxWeight": 50, "group": "Fixed Income"},
            {"ticker": "GLD", "minWeight": 0, "maxWeight": 25, "group": "Alternative"},
        ],
        "groups": [
            {"name": "Equity", "budget": 60},
            {"name": "Fixed Income", "budget": 25},
            {"name": "Alternative", "budget": 15},
        ],
        "objective": "sharpe",
        "initialAmount": 425000,
        "nBootstrap": 40,
        "transactionCostFixed": 3,
        "rebalanceThreshold": 5,
        "riskFreeRate": 4,
        "riskFreeRateEur": 2,
    }
    explore = {
        "categories": ["US Large Cap"],
        "categorySelection": "selected",
        "minHistoryYears": 20,
        "linkageMethod": "ward",
        "nClusters": 3,
        "maxClusters": 6,
        "stabilityBootstrap": 0,
        "randomSeed": 42,
    }
    stockselection = {
        "watchlist": [
            {"ticker": "AAPL", "model": "auto"},
            {"ticker": "MSFT", "model": "auto"},
            {"ticker": "PETR4.SA", "model": "auto"},
        ],
        "starred": ["AAPL", "MSFT"],
        "valuationSettings": {
            "perpetualGrowth": 2,
            "projectionYears": 5,
            "brGrowthRate": 5,
            "undervaluedBelow": 0.85,
            "overvaluedAbove": 1.15,
        },
        "qualitySettings": {},
    }
    networth = {
        "baseCurrency": "EUR",
        "displayCurrencies": ["EUR", "USD", "BRL"],
        "availableAssetClasses": ["Cash", "Equity", "Fixed Income", "Real Estate"],
        "availableTags": ["Emergency Fund", "Retirement", "Taxable", "Real Estate"],
        "snapshots": [
            {
                "id": "snap-demo-2026-01",
                "date": "2026-01-31",
                "accounts": [
                    {
                        "id": "acct-cash-demo",
                        "name": "Demo Cash",
                        "person": "Demo Household",
                        "category": "Cash",
                        "mode": "manual",
                        "baseCurrency": "EUR",
                        "manualBalances": {"EUR": 35000},
                        "EUR": 35000,
                        "assetClasses": [],
                    },
                    {
                        "id": "acct-broker-demo",
                        "name": "Demo Brokerage",
                        "person": "Demo Household",
                        "category": "Investments",
                        "mode": "structured",
                        "baseCurrency": "EUR",
                        "cash": 55000,
                        "cashCurrency": "EUR",
                        "cashKnown": True,
                        "assetClasses": [
                            {
                                "id": "class-equity-demo",
                                "name": "Equity",
                                "target": 70,
                                "targetType": "pct",
                                "holdings": [
                                    {
                                        "id": "holding-equity-demo",
                                        "ticker": "DEMO-EQ",
                                        "qty": 500,
                                        "currency": "EUR",
                                        "costBasis": 190000,
                                        "costBasisKnown": True,
                                        "currentValue": 250000,
                                        "target": 100,
                                    }
                                ],
                            },
                            {
                                "id": "class-fixed-income-demo",
                                "name": "Fixed Income",
                                "target": 30,
                                "targetType": "pct",
                                "holdings": [
                                    {
                                        "id": "holding-fixed-income-demo",
                                        "ticker": "DEMO-FI",
                                        "qty": 900,
                                        "currency": "EUR",
                                        "costBasis": 90000,
                                        "costBasisKnown": True,
                                        "currentValue": 85000,
                                        "target": 100,
                                    }
                                ],
                            },
                        ],
                    },
                ],
            }
        ],
        "groupTagWeights": {},
        "rebalanceThreshold": 5,
    }
    budget_clock = "2026-01-01T00:00:00.000Z"
    budget = {
        "schemaVersion": 2,
        "baseCurrency": "EUR",
        "fxRates": {"USD/EUR": 0.92, "BRL/EUR": 0.17},
        "fxRatesByDate": {},
        "decimals": 0,
        "availableTags": ["Salary", "Rent", "Groceries", "Investing", "Travel"],
        "tagHealthWarnings": [],
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "static",
                "groups": [
                    {
                        "id": "budget-group-income-demo",
                        "name": "Income",
                        "type": "income",
                        "updatedAt": budget_clock,
                        "categories": [
                            {
                                "id": "budget-category-work-demo",
                                "name": "Work",
                                "updatedAt": budget_clock,
                                "items": [
                                    {
                                        "id": "budget-item-salary-demo",
                                        "name": "Salary",
                                        "updatedAt": budget_clock,
                                    }
                                ],
                            }
                        ],
                    },
                    {
                        "id": "budget-group-expenses-demo",
                        "name": "Expenses",
                        "type": "expense",
                        "updatedAt": budget_clock,
                        "categories": [
                            {
                                "id": "budget-category-living-demo",
                                "name": "Living",
                                "updatedAt": budget_clock,
                                "items": [
                                    {
                                        "id": "budget-item-rent-demo",
                                        "name": "Rent",
                                        "updatedAt": budget_clock,
                                    },
                                    {
                                        "id": "budget-item-groceries-demo",
                                        "name": "Groceries",
                                        "updatedAt": budget_clock,
                                    },
                                ],
                            },
                            {
                                "id": "budget-category-savings-demo",
                                "name": "Savings",
                                "updatedAt": budget_clock,
                                "items": [
                                    {
                                        "id": "budget-item-investing-demo",
                                        "name": "Investing",
                                        "updatedAt": budget_clock,
                                    },
                                    {
                                        "id": "budget-item-travel-demo",
                                        "name": "Travel",
                                        "updatedAt": budget_clock,
                                    },
                                ],
                            },
                        ],
                    },
                ],
                "values": {
                    "Salary": monthly_values(7600),
                    "Rent": monthly_values(-1700),
                    "Groceries": monthly_values(-650),
                    "Investing": monthly_values(-2500),
                    "Travel": [-300, -250, -400, -800, -1200, -900, -350, -300, -450, -500, -700, -900],
                },
                "valueItemIds": {
                    "Salary": "budget-item-salary-demo",
                    "Rent": "budget-item-rent-demo",
                    "Groceries": "budget-item-groceries-demo",
                    "Investing": "budget-item-investing-demo",
                    "Travel": "budget-item-travel-demo",
                },
                "staticValueMeta": {
                    "Salary": [budget_clock] * 12,
                    "Rent": [budget_clock] * 12,
                    "Groceries": [budget_clock] * 12,
                    "Investing": [budget_clock] * 12,
                    "Travel": [budget_clock] * 12,
                },
                "schemaTombstones": {},
            }
        },
    }
    project_root = str(Path(__file__).resolve().parent.parent)
    if project_root not in sys.path:
        sys.path.insert(0, project_root)
    from server.features.budget.catalog import capture_budget_financial_baselines

    budget = capture_budget_financial_baselines(budget, mapping_id="synthetic-budget-seed-v1")
    budget["_budgetDataset"] = {
        "schemaVersion": 1,
        "kind": "catalog-preview",
        "id": str(uuid.uuid5(uuid.NAMESPACE_URL, "https://meridian.invalid/synthetic/budget-catalog/v1")),
        "sourceFingerprint": hashlib.sha256(
            json.dumps(budget, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
        ).hexdigest(),
        "createdAt": NOW,
    }
    tax = {
        "activeId": "tax-demo-2024",
        "analyses": [
            {
                "id": "tax-demo-2024",
                "name": "Demo 2024",
                "year": 2024,
                "csvFiles": [],
                "pwcFiles": [],
                "kist_rate": 0,
                "married": False,
                "spekCarryBack": False,
                "spekCarryBackCap": "1000000",
                "jointSplitScheduleByYear": {},
            }
        ],
    }
    visible_tabs = {
        "retirement": True,
        "portfolio": True,
        "stockselection": True,
        "networth": True,
        "budget": True,
        "tax": True,
    }

    return {
        "retirement": retirement,
        "realestate": realestate,
        "backtest": backtest,
        "optimize": optimize,
        "explore": explore,
        "stockselection": stockselection,
        "networth": networth,
        BUDGET_NAME: budget,
        "tax": tax,
        "visibleTabs": visible_tabs,
        "dataSource": "yfinance",
    }


def _budget_seed_allowed(configs_dir: Path, identity: dict, *, force: bool, synthetic_root: bool) -> bool:
    canonical = configs_dir / f"{BUDGET_NAME}.json"
    receipt = configs_dir / BUDGET_RECEIPT
    for path in (configs_dir, canonical, receipt):
        if path.is_symlink() or (path.exists() and path != configs_dir and path.stat().st_nlink != 1):
            raise ValueError("Refusing an aliased Budget seed destination")
        if path.exists() and path != configs_dir and not stat.S_ISREG(path.stat().st_mode):
            raise ValueError("Refusing a non-file Budget seed destination")
    if canonical.exists() != receipt.exists():
        raise ValueError("Budget dataset/receipt is incomplete; restore it instead of reseeding")
    if canonical.exists():
        existing = json.loads(canonical.read_text(encoding="utf-8"))
        existing_receipt = json.loads(receipt.read_text(encoding="utf-8"))
        if (
            not isinstance(existing, dict)
            or not isinstance(existing_receipt, dict)
            or set(existing_receipt) != {"schemaVersion", "kind", "id", "sourceFingerprint", "createdAt"}
            or existing_receipt.get("kind") != "catalog-preview"
            or existing.get("_budgetDataset") != existing_receipt
        ):
            raise ValueError("Budget dataset/receipt mismatch; restore it instead of reseeding")
        if force and (not synthetic_root or existing_receipt != identity):
            raise ValueError("Refusing to overwrite a Budget not owned by this synthetic generator")
        return force
    for name in ("budget.json", "budget-retirement.json", "budget-retirement-backup"):
        target = configs_dir / name
        if target.exists() or target.is_symlink():
            raise ValueError("Existing legacy/retired Budget requires explicit migration or recovery, not seeding")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("DATA_DIR", ".container-data"),
        help="Meridian data directory to seed (default: DATA_DIR or .container-data)",
    )
    parser.add_argument("--force", action="store_true", help="overwrite existing demo config files")
    parser.add_argument(
        "--reset",
        action="store_true",
        help="remove generated demo config files; refuses to reset without DEMO_DATA.md sentinel",
    )
    args = parser.parse_args()

    data_dir = Path(args.data_dir).expanduser().resolve()
    configs_dir = data_dir / "configs"
    manifest_path = data_dir / "DEMO_DATA.md"

    if args.reset:
        if not manifest_path.exists() or "tools/seed_demo_data.py" not in manifest_path.read_text(errors="replace"):
            print(
                f"Refusing to reset {data_dir}: DEMO_DATA.md sentinel is missing or not from this generator.",
                file=sys.stderr,
            )
            return 2
        removed: list[Path] = []
        for name in (*[f"{name}.json" for name in DEMO_CONFIG_NAMES], BUDGET_RECEIPT):
            target = configs_dir / name
            if target.exists():
                target.unlink()
                removed.append(target)
        legacy = configs_dir / "budget.json"
        if legacy.is_file() and not legacy.is_symlink():
            try:
                legacy_value = json.loads(legacy.read_text(encoding="utf-8"))
            except (ValueError, UnicodeError):
                legacy_value = None
            legacy_meta = legacy_value.get("_meta") if isinstance(legacy_value, dict) else None
            if isinstance(legacy_meta, dict) and legacy_meta.get("deviceId") == DEVICE_ID:
                legacy.unlink()
                removed.append(legacy)
        for target in strategy_market_files(data_dir):
            if target.exists():
                target.unlink()
                removed.append(target)
        manifest_path.unlink()
        print(f"Reset demo data under {data_dir}")
        if removed:
            print("Removed:")
            for path in removed:
                print(f"  {path.relative_to(data_dir)}")
        return 0

    configs = demo_configs()
    synthetic_root = manifest_path.is_file() and "tools/seed_demo_data.py" in manifest_path.read_text(
        encoding="utf-8", errors="replace"
    )
    try:
        write_budget = _budget_seed_allowed(
            configs_dir, configs[BUDGET_NAME]["_budgetDataset"], force=args.force, synthetic_root=synthetic_root
        )
    except (ValueError, OSError) as exc:
        print(f"Refusing Budget seed: {exc}", file=sys.stderr)
        return 2
    configs_dir.mkdir(parents=True, exist_ok=True)

    written: list[Path] = []
    skipped: list[Path] = []
    for version, (name, payload) in enumerate(configs.items(), start=1):
        target = configs_dir / f"{name}.json"
        if name == BUDGET_NAME:
            receipt = configs_dir / BUDGET_RECEIPT
            if not write_budget:
                skipped.extend((target, receipt))
                continue
            receipt.write_text(json.dumps(payload["_budgetDataset"], indent=2, sort_keys=True) + "\n", encoding="utf-8")
            written.append(receipt)
        if target.exists() and not args.force:
            skipped.append(target)
            continue
        target.write_text(json.dumps(with_meta(payload, version), indent=2, sort_keys=True) + "\n", encoding="utf-8")
        written.append(target)

    market_written, market_skipped = seed_strategy_market_data(data_dir, args.force)
    written.extend(market_written)
    skipped.extend(market_skipped)

    manifest = {
        "generatedAt": datetime.now(UTC).isoformat(),
        "generator": "tools/seed_demo_data.py",
        "synthetic": True,
        "note": "Deterministic fake onboarding data. Do not replace with anonymized personal data.",
        "written": [str(path.relative_to(data_dir)) for path in written],
        "skipped": [str(path.relative_to(data_dir)) for path in skipped],
    }
    manifest_path.write_text(
        "# Meridian Demo Data\n\n"
        "This directory was seeded by `tools/seed_demo_data.py` with deterministic "
        "synthetic data for contributor onboarding. It must not contain real or "
        "anonymized personal financial data.\n\n"
        f"```json\n{json.dumps(manifest, indent=2)}\n```\n"
    )

    print(f"Seeded demo data under {data_dir}")
    if written:
        print("Written:")
        for path in written:
            print(f"  {path.relative_to(data_dir)}")
    if skipped:
        print("Skipped existing files (use --force to overwrite):")
        for path in skipped:
            print(f"  {path.relative_to(data_dir)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
