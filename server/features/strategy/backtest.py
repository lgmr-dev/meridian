import os
from collections.abc import Generator
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

import numpy as np
import pandas as pd

from server.features.retirement.engine import (
    TickerWeight,
    _monthly_price_returns,
    apply_denomination_transform,
    apply_nominal_denomination_transform,
    generate_bootstrap_index_matrix,
)
from server.platform.market_data.downloads import (
    STRATEGY_HISTORY_START,
    _effective_ticker_data_source,
    _inflation_csv_path,
    _inflation_csv_write_path,
    _load_monthly_price_levels,
    _monthly_inflation_rates,
    _read_ticker_manifest,
    _ticker_csv_path,
    _ticker_csv_write_path,
    _validate_raw_monthly_inflation_levels,
    _write_ticker_manifest,
    download_cpi,
    download_ticker,
    estimated_cpi_months,
)

_EXPOSURE_TOLERANCE = 1e-6
_DRAWDOWN_TIE_TOLERANCE = 1e-12
_NEGATIVE_DIVIDEND_TOLERANCE = 1e-12
_MIN_EXECUTED_ORDER_NOTIONAL = 0.01
_UNEXECUTED_LIQUIDATION = "Could not execute the requested fee-aware margin liquidation"
_MC_PATH_CHUNK = 1000
_TRANSACTION_COST_EVENTS = (
    "initial_purchases",
    "scheduled_rebalances",
    "threshold_rebalances",
    "forced_liquidations",
    "contributions",
    "interest_funded_sales",
)


def _liquidate_to_target_leverage(
    asset_values: np.ndarray,
    debt: float,
    target_leverage: float,
    spread_pct: float,
) -> tuple[np.ndarray, float, float, float, float, float]:
    gross = float(np.sum(np.abs(asset_values)))
    equity = gross - debt
    if gross <= 0 or equity <= 0:
        return np.zeros_like(asset_values), 0.0, 0.0, 0.0, max(gross, 0.0), 0.0
    target = max(float(target_leverage), 1.0)
    denominator = 1.0 - target * spread_pct
    if denominator <= 0:
        raise ValueError("transaction spread is too large for the requested liquidation target")
    sale = max((gross - target * equity) / denominator, 0.0)
    sale = min(sale, gross)
    cost = sale * spread_pct
    new_gross = max(gross - sale, 0.0)
    new_equity = max(equity - cost, 0.0)
    if new_gross <= 0 or new_equity <= 0:
        return np.zeros_like(asset_values), 0.0, 0.0, 0.0, sale, cost
    scaled = asset_values * (new_gross / gross)
    new_debt = max(new_gross - new_equity, 0.0)
    return scaled, new_debt, new_equity, new_gross, sale, cost


def _liquidate_to_target_leverage_with_costs(
    asset_values: np.ndarray,
    debt: float,
    target_leverage: float,
    spread_pct: float,
    fixed_fee: float,
) -> tuple[np.ndarray, float, float, float, float, float, dict[str, float | int]]:
    current = np.asarray(asset_values, dtype=float)
    gross = float(np.sum(np.abs(current)))
    equity = gross - debt
    empty = {"spread": 0.0, "fixed": 0.0, "order_count": 0}
    if gross <= 0 or equity <= 0:
        return np.zeros_like(current), 0.0, 0.0, 0.0, max(gross, 0.0), 0.0, empty
    target = max(float(target_leverage), 1.0)
    denominator = 1.0 - target * spread_pct
    if denominator <= 0:
        raise ValueError("transaction spread is too large for the requested liquidation target")

    tolerance = 1e-10 * max(gross, 1.0)
    solved_sale = None
    solved_orders = 0
    for assumed_orders in range(current.size + 1):
        candidate = (gross - target * equity + target * fixed_fee * assumed_orders) / denominator
        if candidate < -tolerance or candidate > gross + tolerance:
            continue
        sold_by_asset = current * (max(candidate, 0.0) / gross)
        actual_orders = int(np.count_nonzero(sold_by_asset >= _MIN_EXECUTED_ORDER_NOTIONAL))
        if actual_orders == assumed_orders:
            solved_sale = min(max(candidate, 0.0), gross)
            solved_orders = actual_orders
            break
    if solved_sale is None:
        raise BacktestInputError(_UNEXECUTED_LIQUIDATION)

    spread_cost = solved_sale * spread_pct
    fixed_cost = fixed_fee * solved_orders
    cost = spread_cost + fixed_cost
    new_gross = max(gross - solved_sale, 0.0)
    new_equity = max(equity - cost, 0.0)
    if new_gross <= 0 or new_equity <= 0:
        return (
            np.zeros_like(current),
            0.0,
            0.0,
            0.0,
            solved_sale,
            cost,
            {
                "spread": spread_cost,
                "fixed": fixed_cost,
                "order_count": solved_orders,
            },
        )
    scaled = current * (new_gross / gross)
    new_debt = max(new_gross - new_equity, 0.0)
    return (
        scaled,
        new_debt,
        new_equity,
        new_gross,
        solved_sale,
        cost,
        {
            "spread": spread_cost,
            "fixed": fixed_cost,
            "order_count": solved_orders,
        },
    )


def _rebalance_positions_with_spread(
    asset_values: np.ndarray,
    equity: float | np.ndarray,
    target_weights: np.ndarray,
    spread_pct: float,
) -> tuple[np.ndarray, float | np.ndarray]:
    current = np.asarray(asset_values, dtype=float)
    scalar = current.ndim == 1
    if scalar:
        current = current[None, :]
    if current.ndim != 2:
        raise ValueError("asset_values must be a one- or two-dimensional array")
    if not np.isfinite(current).all() or (current < 0).any():
        raise ValueError("asset_values must contain finite non-negative positions")

    targets = np.asarray(target_weights, dtype=float)
    if targets.ndim != 1 or targets.shape[0] != current.shape[1]:
        raise ValueError("target_weights must align one-to-one with asset positions")
    if not np.isfinite(targets).all() or (targets < 0).any():
        raise ValueError("target_weights must contain finite non-negative weights")
    target_gross = float(np.sum(targets))
    if target_gross <= 0:
        raise ValueError("target_weights must have positive gross exposure")
    if spread_pct < 0 or not np.isfinite(spread_pct):
        raise ValueError("spread_pct must be finite and non-negative")
    if spread_pct * target_gross >= 1.0:
        raise ValueError("transaction spread is too large for the requested rebalance target")

    equity_rows = np.asarray(equity, dtype=float)
    if equity_rows.ndim == 0:
        equity_rows = np.full(current.shape[0], float(equity_rows))
    if equity_rows.ndim != 1 or equity_rows.shape[0] != current.shape[0]:
        raise ValueError("equity must align one-to-one with position rows")
    if not np.isfinite(equity_rows).all():
        raise ValueError("equity must be finite")
    equity_rows = np.maximum(equity_rows, 0.0)

    if spread_pct == 0:
        positions = equity_rows[:, None] * targets[None, :]
        costs = np.zeros(current.shape[0], dtype=float)
        return (positions[0], float(costs[0])) if scalar else (positions, costs)

    gross = np.sum(current, axis=1)
    executable = equity_rows + 1e-12 * np.maximum(equity_rows, 1.0) >= spread_pct * gross
    costs = spread_pct * gross
    positions = np.zeros_like(current)

    if np.any(executable):
        rows = np.flatnonzero(executable)
        cur = current[rows]
        eq = equity_rows[rows]
        gross_cur = gross[rows]
        target_matrix = np.broadcast_to(targets, cur.shape)
        positive_targets = target_matrix > 0
        breakpoints = np.full_like(target_matrix, -np.inf)
        np.divide(cur, target_matrix, out=breakpoints, where=positive_targets)
        np.subtract(eq[:, None], breakpoints, out=breakpoints, where=positive_targets)
        order = np.argsort(-breakpoints, axis=1, kind="stable")
        sorted_breakpoints = np.take_along_axis(breakpoints, order, axis=1)
        sorted_current = np.take_along_axis(cur, order, axis=1)
        sorted_targets = np.take_along_axis(target_matrix, order, axis=1)
        prefix_current = np.concatenate(
            [np.zeros((len(rows), 1)), np.cumsum(sorted_current, axis=1)],
            axis=1,
        )
        prefix_targets = np.concatenate(
            [np.zeros((len(rows), 1)), np.cumsum(sorted_targets, axis=1)],
            axis=1,
        )

        solved = np.zeros(len(rows), dtype=bool)
        solved_cost = np.zeros(len(rows), dtype=float)
        tolerance = 1e-10 * np.maximum(eq, 1.0)
        n_assets = cur.shape[1]
        for buy_count in range(n_assets + 1):
            current_delta = gross_cur - 2.0 * prefix_current[:, buy_count]
            target_delta = 2.0 * prefix_targets[:, buy_count] - target_gross
            candidate = spread_pct * (current_delta + target_delta * eq) / (1.0 + spread_pct * target_delta)
            upper = sorted_breakpoints[:, buy_count - 1] if buy_count else np.full(len(rows), np.inf)
            lower = sorted_breakpoints[:, buy_count] if buy_count < n_assets else np.full(len(rows), -np.inf)
            stable = (
                (~solved)
                & (candidate >= -tolerance)
                & (candidate <= eq + tolerance)
                & (candidate <= upper + tolerance)
                & (candidate >= lower - tolerance)
            )
            solved_cost[stable] = np.maximum(candidate[stable], 0.0)
            solved[stable] = True

        if not solved.all():
            raise RuntimeError("could not solve the self-financing rebalance transaction cost")
        target_positions = targets[None, :] * np.maximum(eq - solved_cost, 0.0)[:, None]
        actual_cost = spread_pct * np.sum(np.abs(target_positions - cur), axis=1)
        residual = np.abs(actual_cost - solved_cost)
        if np.any(residual > 1e-8 * np.maximum(eq, 1.0)):
            raise RuntimeError("self-financing rebalance transaction cost did not reconcile")
        positions[rows] = target_positions
        costs[rows] = actual_cost

    return (positions[0], float(costs[0])) if scalar else (positions, costs)


def _rebalance_positions_with_costs(
    asset_values: np.ndarray,
    equity: float | np.ndarray,
    target_weights: np.ndarray,
    spread_pct: float,
    fixed_fee: float,
) -> tuple[np.ndarray, float | np.ndarray, dict[str, float | int | np.ndarray]]:
    current = np.asarray(asset_values, dtype=float)
    scalar = current.ndim == 1
    rows = current[None, :] if scalar else current
    if rows.ndim != 2:
        raise ValueError("asset_values must be a one- or two-dimensional array")
    targets = np.asarray(target_weights, dtype=float)
    if targets.ndim != 1 or targets.shape[0] != rows.shape[1]:
        raise ValueError("target_weights must align one-to-one with asset positions")
    if fixed_fee < 0 or not np.isfinite(fixed_fee):
        raise ValueError("fixed_fee must be finite and non-negative")

    equity_rows = np.asarray(equity, dtype=float)
    if equity_rows.ndim == 0:
        equity_rows = np.full(rows.shape[0], float(equity_rows))
    if equity_rows.ndim != 1 or equity_rows.shape[0] != rows.shape[0]:
        raise ValueError("equity must align one-to-one with position rows")

    intended = equity_rows[:, None] * targets[None, :] - rows
    order_counts = np.count_nonzero(
        np.abs(intended) >= _MIN_EXECUTED_ORDER_NOTIONAL,
        axis=1,
    ).astype(int)
    fixed_costs = fixed_fee * order_counts
    tolerance = 1e-12 * np.maximum(equity_rows, 1.0)
    if np.any(fixed_costs > equity_rows + tolerance):
        raise BacktestInputError("Fixed transaction fees exceed the equity available for the requested orders")
    spread_equity = np.maximum(equity_rows - fixed_costs, 0.0)
    positions, spread_costs = _rebalance_positions_with_spread(
        rows,
        spread_equity,
        targets,
        spread_pct,
    )
    spread_costs = np.asarray(spread_costs, dtype=float)
    total_costs = fixed_costs + spread_costs

    if scalar:
        return (
            positions[0],
            float(total_costs[0]),
            {
                "spread": float(spread_costs[0]),
                "fixed": float(fixed_costs[0]),
                "order_count": int(order_counts[0]),
            },
        )
    return (
        positions,
        total_costs,
        {
            "spread": spread_costs,
            "fixed": fixed_costs,
            "order_count": order_counts,
        },
    )


def _money_units(value: float) -> int:
    return int((Decimal(str(max(float(value), 0.0))) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _serialize_transaction_accounting(
    event_costs: dict[str, float],
    event_orders: dict[str, int],
    spread_total: float,
    fixed_total: float,
) -> dict:
    event_units = {key: _money_units(value) for key, value in event_costs.items()}
    total_units = sum(event_units.values())
    fixed_units = min(_money_units(fixed_total), total_units)
    spread_units = total_units - fixed_units
    return {
        "transaction_costs": total_units / 100.0,
        "transaction_cost_minor_units": total_units,
        "transaction_cost_breakdown": {key: value / 100.0 for key, value in event_units.items()},
        "transaction_cost_breakdown_minor_units": event_units,
        "transaction_cost_components": {
            "spread": spread_units / 100.0,
            "fixed": fixed_units / 100.0,
        },
        "transaction_cost_components_minor_units": {
            "spread": spread_units,
            "fixed": fixed_units,
        },
        "transaction_order_count": int(sum(event_orders.values())),
        "transaction_order_breakdown": {key: int(value) for key, value in event_orders.items()},
        "rebalance_costs": (event_units.get("scheduled_rebalances", 0) + event_units.get("threshold_rebalances", 0))
        / 100.0,
    }


def _purchase_proportionally_with_costs(
    amount: float,
    allocation_weights: np.ndarray,
    spread_pct: float,
    fixed_fee: float,
) -> tuple[float, dict[str, float | int]]:
    weights = np.asarray(allocation_weights, dtype=float)
    intended = np.maximum(amount, 0.0) * weights
    order_count = int(np.count_nonzero(intended >= _MIN_EXECUTED_ORDER_NOTIONAL))
    fixed_cost = fixed_fee * order_count
    if fixed_cost > amount + 1e-12 * max(amount, 1.0):
        raise BacktestInputError("Fixed transaction fees exceed the contribution available for investment")
    invested = max(amount - fixed_cost, 0.0) / (1.0 + spread_pct)
    spread_cost = invested * spread_pct
    return invested, {
        "spread": spread_cost,
        "fixed": fixed_cost,
        "order_count": order_count,
    }


def _sell_proportionally_for_cash(
    asset_values: np.ndarray,
    cash_needed: float,
    spread_pct: float,
    fixed_fee: float,
) -> tuple[np.ndarray, float, float, dict[str, float | int]]:
    current = np.asarray(asset_values, dtype=float)
    gross = float(np.sum(current))
    if cash_needed <= 0 or gross <= 0:
        return current.copy(), 0.0, 0.0, {"spread": 0.0, "fixed": 0.0, "order_count": 0}
    if spread_pct >= 1.0:
        raise ValueError("transaction spread must be below 100% for a funded sale")

    tolerance = 1e-10 * max(gross, 1.0)
    solved_sale = None
    solved_orders = 0
    for assumed_orders in range(current.size + 1):
        candidate = (cash_needed + fixed_fee * assumed_orders) / (1.0 - spread_pct)
        if candidate > gross + tolerance:
            continue
        sold_by_asset = current * (max(candidate, 0.0) / gross)
        actual_orders = int(np.count_nonzero(sold_by_asset >= _MIN_EXECUTED_ORDER_NOTIONAL))
        if actual_orders == assumed_orders:
            solved_sale = min(max(candidate, 0.0), gross)
            solved_orders = actual_orders
            break

    if solved_sale is None:
        solved_sale = gross
        solved_orders = int(np.count_nonzero(current >= _MIN_EXECUTED_ORDER_NOTIONAL))
    spread_cost = solved_sale * spread_pct
    fixed_cost = fixed_fee * solved_orders
    total_cost = min(spread_cost + fixed_cost, solved_sale)
    remaining = current * (max(gross - solved_sale, 0.0) / gross)
    return (
        remaining,
        solved_sale,
        total_cost,
        {
            "spread": min(spread_cost, total_cost),
            "fixed": max(total_cost - min(spread_cost, total_cost), 0.0),
            "order_count": solved_orders,
        },
    )


def _sell_rows_for_cash(
    asset_values: np.ndarray,
    cash_needed: np.ndarray,
    spread_pct: float,
    fixed_fee: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    current = np.asarray(asset_values, dtype=float)
    gross = np.sum(current, axis=1)
    active = (cash_needed > 0) & (gross > 0)
    remaining = current.copy()
    spread_part = np.zeros(len(current))
    fixed_part = np.zeros(len(current))
    orders = np.zeros(len(current), dtype=np.int64)
    if not np.any(active):
        return remaining, spread_part, fixed_part, orders
    if spread_pct >= 1.0:
        raise ValueError("transaction spread must be below 100% for a funded sale")

    rows = np.flatnonzero(active)
    cur = current[rows]
    row_gross = gross[rows]
    cash = cash_needed[rows]
    assumed = np.zeros(len(rows), dtype=np.int64)
    for _ in range(cur.shape[1] + 1):
        candidate = (cash + fixed_fee * assumed) / (1.0 - spread_pct)
        sold_by_asset = cur * (np.maximum(candidate, 0.0) / row_gross)[:, None]
        executed = np.count_nonzero(sold_by_asset >= _MIN_EXECUTED_ORDER_NOTIONAL, axis=1)
        if np.array_equal(executed, assumed):
            break
        assumed = executed

    tolerance = 1e-10 * np.maximum(row_gross, 1.0)
    solved = ~(candidate > row_gross + tolerance)
    sale = np.where(solved, np.minimum(np.maximum(candidate, 0.0), row_gross), row_gross)
    row_orders = np.where(solved, assumed, np.count_nonzero(cur >= _MIN_EXECUTED_ORDER_NOTIONAL, axis=1))
    spread_cost = sale * spread_pct
    fixed_cost = fixed_fee * row_orders
    total_cost = np.minimum(spread_cost + fixed_cost, sale)
    remaining[rows] = cur * (np.maximum(row_gross - sale, 0.0) / row_gross)[:, None]
    spread_part[rows] = np.minimum(spread_cost, total_cost)
    fixed_part[rows] = np.maximum(total_cost - spread_part[rows], 0.0)
    orders[rows] = row_orders
    return remaining, spread_part, fixed_part, orders


def _liquidate_rows_to_target_leverage(
    asset_values: np.ndarray,
    debt: np.ndarray,
    target_leverage: float,
    spread_pct: float,
    fixed_fee: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    current = np.asarray(asset_values, dtype=float)
    n_rows, n_assets = current.shape
    gross = np.sum(np.abs(current), axis=1)
    equity = gross - debt
    active = (gross > 0) & (equity > 0)
    positions = np.zeros_like(current)
    new_debt = np.zeros(n_rows)
    new_equity = np.zeros(n_rows)
    new_gross = np.zeros(n_rows)
    sale = np.maximum(gross, 0.0)
    spread_cost = np.zeros(n_rows)
    fixed_cost = np.zeros(n_rows)
    orders = np.zeros(n_rows, dtype=np.int64)
    failed = np.zeros(n_rows, dtype=bool)
    if not np.any(active):
        return positions, new_debt, new_equity, new_gross, sale, spread_cost, fixed_cost, orders, failed
    target = max(float(target_leverage), 1.0)
    denominator = 1.0 - target * spread_pct
    if denominator <= 0:
        raise ValueError("transaction spread is too large for the requested liquidation target")

    rows = np.flatnonzero(active)
    cur = current[rows]
    row_gross = gross[rows]
    row_equity = equity[rows]
    tolerance = 1e-10 * np.maximum(row_gross, 1.0)
    solved = np.zeros(len(rows), dtype=bool)
    row_sale = np.zeros(len(rows))
    row_orders = np.zeros(len(rows), dtype=np.int64)
    for assumed_orders in range(n_assets + 1):
        candidate = (row_gross - target * row_equity + target * fixed_fee * assumed_orders) / denominator
        sold_by_asset = cur * (np.maximum(candidate, 0.0) / row_gross)[:, None]
        executed = np.count_nonzero(sold_by_asset >= _MIN_EXECUTED_ORDER_NOTIONAL, axis=1)
        in_range = ~((candidate < -tolerance) | (candidate > row_gross + tolerance))
        hit = ~solved & in_range & (executed == assumed_orders)
        row_sale[hit] = np.minimum(np.maximum(candidate[hit], 0.0), row_gross[hit])
        row_orders[hit] = executed[hit]
        solved |= hit
        if solved.all():
            break

    row_spread = row_sale * spread_pct
    row_fixed = fixed_fee * row_orders
    row_new_gross = np.maximum(row_gross - row_sale, 0.0)
    row_new_equity = np.maximum(row_equity - (row_spread + row_fixed), 0.0)
    kept = solved & (row_new_gross > 0) & (row_new_equity > 0)
    kept_rows = rows[kept]
    positions[kept_rows] = cur[kept] * (row_new_gross[kept] / row_gross[kept])[:, None]
    new_debt[kept_rows] = np.maximum(row_new_gross[kept] - row_new_equity[kept], 0.0)
    new_equity[kept_rows] = row_new_equity[kept]
    new_gross[kept_rows] = row_new_gross[kept]
    sale[rows] = row_sale
    spread_cost[rows] = row_spread
    fixed_cost[rows] = row_fixed
    orders[rows] = row_orders
    unsolved = rows[~solved]
    failed[unsolved] = True
    positions[unsolved] = current[unsolved]
    new_debt[unsolved] = debt[unsolved]
    new_equity[unsolved] = equity[unsolved]
    new_gross[unsolved] = gross[unsolved]
    return positions, new_debt, new_equity, new_gross, sale, spread_cost, fixed_cost, orders, failed


class BacktestInputError(ValueError):
    pass


def _published_return_bounds(levels: pd.Series, quantum: pd.Series) -> tuple[pd.Series, pd.Series]:
    values = levels.to_numpy(dtype=float)
    quantum_values = quantum.reindex(levels.index).to_numpy(dtype=float)
    if not np.isfinite(quantum_values).all() or np.any(quantum_values <= 0):
        raise ValueError("Published quote precision must be finite and positive")
    previous_half = quantum_values[:-1] / 2.0
    current_half = quantum_values[1:] / 2.0
    previous = values[:-1]
    current = values[1:]
    if np.any(previous <= previous_half) or np.any(current <= current_half):
        raise ValueError("Published quote precision is not smaller than the observed price level")
    lower = (current - current_half) / (previous + previous_half) - 1.0
    upper = (current + current_half) / (previous - previous_half) - 1.0
    index = levels.index[1:]
    return pd.Series(lower, index=index), pd.Series(upper, index=index)


def _precision_validated_price_returns(
    ticker: str,
    monthly_levels: pd.DataFrame,
    total_returns: pd.Series,
    price_returns: pd.Series,
) -> pd.Series:
    quantums = monthly_levels.attrs.get("quote_quantum")
    try:
        total_quantum = pd.Series(quantums["Adj Close"], index=monthly_levels.index, dtype=float)
        price_quantum = pd.Series(quantums["Close"], index=monthly_levels.index, dtype=float)
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError(f"Published quote precision is unavailable for {ticker}") from exc

    total_low, total_high = _published_return_bounds(monthly_levels["Adj Close"], total_quantum)
    price_low, price_high = _published_return_bounds(monthly_levels["Close"], price_quantum)
    dividend_low = total_low - price_high
    dividend_high = total_high - price_low
    no_distribution = (
        ~monthly_levels["Has Distribution"].iloc[1:]
        if "Has Distribution" in monthly_levels
        else pd.Series(False, index=total_returns.index)
    )
    provably_negative = (dividend_high < -_NEGATIVE_DIVIDEND_TOLERANCE) & ~no_distribution
    if provably_negative.any():
        bad_date = dividend_high.index[int(np.flatnonzero(provably_negative.to_numpy())[0])]
        raise BacktestInputError(
            f"Provider total-return and price-only histories are inconsistent for {ticker} at "
            f"{bad_date.to_period('M')}; refresh data or change provider"
        )

    unresolved = (dividend_low <= _NEGATIVE_DIVIDEND_TOLERANCE) & (dividend_high >= -_NEGATIVE_DIVIDEND_TOLERANCE)
    validated = price_returns.copy()
    zero_income = unresolved | no_distribution
    validated.loc[zero_income] = total_returns.loc[zero_income]
    return validated


@dataclass
class BacktestConfig:
    initial_amount: float = 600_000.0
    weights: list[TickerWeight] = field(default_factory=list)
    start_year: int | None = None
    end_year: int | None = None
    rebalance: str = "annual"
    cashflow_mode: str = "none"
    cashflow_monthly: float = 0.0
    cashflow_inflate: bool = False
    compare_spy: bool = False
    compare_equal: bool = False
    risk_free_rate: float = 0.04
    monte_carlo: bool = False
    n_mc_simulations: int = 2000
    mc_simulation_years: int = 30
    mc_block_min: int = 6
    mc_block_max: int = 24
    mc_seed: int = 42
    leverage_enabled: bool = False
    max_leverage: float = 1.5
    borrow_rate: float = 0.035
    maintenance_margin: float = 0.25
    margin_call_action: str = "deleverage"
    rebalance_spread_pct: float = 0.001
    transaction_cost_fixed: float = 0.0
    rebalance_threshold: float = 0.10
    intra_month_proxy: bool = True
    intra_month_multiplier: float = 1.5
    rate_stress: bool = False
    rolling_windows: list[int] = field(default_factory=list)
    denomination: str = "USD"


def load_backtest_data(
    data_dir: str, tickers: list[str], data_source: str = "yfinance", denomination: str = "USD"
) -> tuple[pd.DataFrame, pd.DataFrame, pd.Series]:
    cpi_monthly = pd.Series(dtype=float)
    if denomination == "USD":
        inf_path = _inflation_csv_path(data_dir)
        if not os.path.exists(inf_path):
            raise FileNotFoundError("inflation.csv not found")
        cpi_raw = pd.read_csv(inf_path)
        if "Date" not in cpi_raw.columns:
            raise ValueError("inflation.csv must have a 'Date' column")
        if "CPI" not in cpi_raw.columns:
            alt = [c for c in cpi_raw.columns if "cpi" in c.lower()]
            if alt:
                cpi_raw = cpi_raw.rename(columns={alt[0]: "CPI"})
            else:
                raise ValueError("inflation.csv must have a 'CPI' column")
        cpi_levels = _validate_raw_monthly_inflation_levels(cpi_raw.set_index("Date")["CPI"], "CPI")
        cpi_end = cpi_levels.resample("ME").last()
        cpi_monthly = _monthly_inflation_rates(cpi_end, "CPI")

    total_dfs, price_dfs = [], []
    source_currencies: dict[str, str] = {}
    for t in tickers:
        effective_source = _effective_ticker_data_source(t, data_source)
        path = _ticker_csv_path(data_dir, t, effective_source)
        if not os.path.exists(path):
            raise FileNotFoundError(f"{t}.csv not found in {data_dir}")
        source_currencies[t] = _read_ticker_manifest(path, t, effective_source)["price_currency"]
        monthly_levels = _load_monthly_price_levels(
            path, t, require_close=True, require_dividends=effective_source == "yfinance"
        )
        total_returns = _monthly_price_returns(monthly_levels["Adj Close"], t, "total-return")
        price_returns = _monthly_price_returns(monthly_levels["Close"], t, "price-only")
        total_dfs.append(total_returns)
        price_dfs.append(_precision_validated_price_returns(t, monthly_levels, total_returns, price_returns))

    total_df = pd.concat(total_dfs, axis=1)
    price_df = pd.concat(price_dfs, axis=1)

    aligned_parts = [total_df, price_df.add_suffix("_price")]
    if denomination == "USD":
        aligned_parts.append(cpi_monthly.rename("__cpi"))
    combined = pd.concat(aligned_parts, axis=1, sort=True).dropna()
    if combined.empty:
        raise ValueError(
            "No overlapping monthly total-return/price-only history remains after aligning "
            f"tickers {tickers}" + (" with inflation.csv" if denomination == "USD" else "")
        )
    finite_mask = np.isfinite(combined.to_numpy(dtype=float))
    if not finite_mask.all():
        bad_row, bad_col = np.argwhere(~finite_mask)[0]
        bad_date = combined.index[int(bad_row)].date()
        bad_name = str(combined.columns[int(bad_col)])
        raise ValueError(f"Non-finite Strategy return in {bad_name} at {bad_date}; check source price/CPI data")

    tickers_list = list(tickers)
    price_cols = [f"{t}_price" for t in tickers_list]
    if denomination == "USD":
        total_out, cpi_out = apply_denomination_transform(
            combined[tickers_list],
            combined["__cpi"],
            denomination,
            data_dir,
            source_currencies=source_currencies,
        )
    else:
        total_out, cpi_out = apply_denomination_transform(
            combined[tickers_list],
            pd.Series(dtype=float),
            denomination,
            data_dir,
            source_currencies=source_currencies,
        )
    price_raw = combined[price_cols].rename(columns=lambda c: c.replace("_price", ""))
    price_out = apply_nominal_denomination_transform(
        price_raw,
        denomination,
        data_dir,
        source_currencies=source_currencies,
    )
    price_out = price_out.loc[total_out.index]
    return (
        total_out,
        price_out,
        cpi_out,
    )


def _comparison_slice(
    total_ret: pd.DataFrame,
    price_ret: pd.DataFrame,
    dates: pd.Index,
    cpi_arr: np.ndarray,
    ticker: str,
) -> tuple[pd.Index, np.ndarray, np.ndarray, np.ndarray]:
    total = total_ret[ticker].reindex(dates)
    price = price_ret[ticker].reindex(dates)
    valid = (total.notna() & price.notna()).to_numpy()
    if int(np.sum(valid)) < 2:
        raise ValueError(
            f"Requested {ticker} comparison has fewer than 2 overlapping monthly observations with primary history"
        )
    comp_dates = dates[valid]
    return (
        comp_dates,
        total.loc[comp_dates].to_numpy(dtype=float).reshape(-1, 1),
        price.loc[comp_dates].to_numpy(dtype=float).reshape(-1, 1),
        np.asarray(cpi_arr, dtype=float)[valid],
    )


def _pad_comparison_values(
    dates: pd.Index, comp_dates: pd.Index, values: np.ndarray, decimals: int
) -> list[float | None]:
    series = pd.Series(np.asarray(values, dtype=float), index=comp_dates).reindex(dates)
    return [None if pd.isna(v) else round(float(v), decimals) for v in series]


def sortino_ratio(excess_returns: np.ndarray, annualize: bool = True) -> float | None:
    """Sortino and Price (1994), "Performance Measurement in a Downside Risk Framework"."""
    downside_std = np.sqrt(np.mean(np.minimum(excess_returns, 0) ** 2))
    if downside_std < 1e-10:
        return None
    ratio = np.mean(excess_returns) / downside_std
    return float(ratio * np.sqrt(12)) if annualize else float(ratio)


def _initial_xirr_date(dates: pd.DatetimeIndex) -> pd.Timestamp:
    if len(dates) == 0:
        raise ValueError("dates must be non-empty for XIRR")
    return dates[0] - pd.offsets.MonthEnd(1)


def _market_returns_from_cashflows(
    wealth: np.ndarray,
    monthly_returns: np.ndarray,
    monthly_cashflows: np.ndarray | None,
    initial_amount: float | None,
) -> tuple[np.ndarray, bool]:
    n_months = len(wealth)
    if monthly_cashflows is not None and len(monthly_cashflows) != n_months:
        raise ValueError("monthly_cashflows must align one-to-one with wealth")
    has_cashflows = monthly_cashflows is not None and float(np.sum(np.abs(monthly_cashflows))) > 0
    if not has_cashflows:
        return monthly_returns, False
    if initial_amount is None or initial_amount < 0:
        raise ValueError("initial_amount required when monthly_cashflows is non-empty")
    wealth_before = np.empty(n_months)
    wealth_before[0] = initial_amount
    if n_months > 1:
        wealth_before[1:] = wealth[:-1]
    market_returns = np.divide(
        wealth - monthly_cashflows - wealth_before,
        wealth_before,
        out=np.zeros(n_months, dtype=float),
        where=wealth_before > 0,
    )
    return market_returns, True


def _performance_drawdown(market_returns: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    returns = np.asarray(market_returns, dtype=float)
    performance = np.concatenate(([1.0], np.cumprod(1.0 + returns)))
    running_max = np.maximum.accumulate(performance)
    drawdown_full = np.divide(
        performance - running_max,
        running_max,
        out=np.zeros_like(performance),
        where=running_max > 0,
    )
    return performance, drawdown_full[1:]


def _annual_return_records(dates: pd.DatetimeIndex, market_returns: np.ndarray) -> list[dict]:
    yearly: dict[int, list[tuple[int, float]]] = {}
    for date, value in zip(dates, market_returns, strict=True):
        yearly.setdefault(int(date.year), []).append((int(date.month), float(value)))

    records: list[dict] = []
    for year in sorted(yearly):
        observations = yearly[year]
        months = {month for month, _ in observations}
        is_partial = len(observations) != 12 or months != set(range(1, 13))
        annual_return = float(np.prod(1.0 + np.asarray([value for _, value in observations])) - 1.0)
        records.append(
            {
                "year": year,
                "return": round(annual_return, 6),
                "months": len(observations),
                "is_partial": is_partial,
            }
        )
    return records


def _compute_stats(
    dates: pd.DatetimeIndex,
    wealth: np.ndarray,
    monthly_returns: np.ndarray,
    cpi_series: np.ndarray,
    risk_free_rate: float,
    monthly_cashflows: np.ndarray | None = None,
    initial_amount: float | None = None,
) -> dict:
    """Calmar ratio: Young (1991)."""
    from server.features.strategy.returns import xirr as _xirr_solve

    n_months = len(wealth)
    n_years = n_months / 12.0

    market_returns, has_cashflows = _market_returns_from_cashflows(
        wealth,
        monthly_returns,
        monthly_cashflows,
        initial_amount,
    )

    cum_twr = float(np.prod(1.0 + market_returns) - 1.0)
    cagr = (((1.0 + cum_twr) ** (1.0 / n_years) - 1.0) if (1.0 + cum_twr) > 0 else -1.0) if n_years > 0 else 0.0

    total_return = cum_twr

    if n_months > 0:
        cum_inflation = float(np.prod(1.0 + cpi_series))
        real_total = (1.0 + cum_twr) / cum_inflation - 1.0 if cum_inflation > 0 else cum_twr
        real_cagr = (
            (((1.0 + real_total) ** (1.0 / n_years) - 1.0) if (1.0 + real_total) > 0 else -1.0) if n_years > 0 else 0.0
        )
    else:
        real_cagr = 0.0

    std_monthly = np.std(market_returns, ddof=1) if len(market_returns) > 1 else 0.0
    std_annual = std_monthly * np.sqrt(12)

    rf_monthly = risk_free_rate / 12.0
    excess = market_returns - rf_monthly
    excess_std = np.std(excess, ddof=1) if len(excess) > 1 else 0.0
    sharpe = (np.mean(excess) / excess_std * np.sqrt(12)) if excess_std > 1e-10 else None
    sortino = sortino_ratio(market_returns)

    performance, drawdown = _performance_drawdown(market_returns)
    if drawdown.size:
        max_dd = float(np.min(drawdown))
        if max_dd < -1e-12:
            trough_candidates = np.flatnonzero(drawdown <= max_dd + _DRAWDOWN_TIE_TOLERANCE)
            max_dd_end_idx = int(trough_candidates[0])
            peak_idx = int(np.argmax(performance[: max_dd_end_idx + 2]))
            max_dd_start = (
                str(_initial_xirr_date(dates).date())
                if peak_idx == 0 and len(dates)
                else str(dates[peak_idx - 1].date())
                if len(dates) >= peak_idx > 0
                else ""
            )
            max_dd_end = str(dates[max_dd_end_idx].date()) if len(dates) > max_dd_end_idx else ""
        else:
            max_dd = 0.0
            max_dd_start = ""
            max_dd_end = ""
    else:
        max_dd = 0.0
        max_dd_start = ""
        max_dd_end = ""

    complete_years = [record for record in _annual_return_records(dates, market_returns) if not record["is_partial"]]
    best_year = max(complete_years, key=lambda item: item["return"]) if complete_years else None
    worst_year = min(complete_years, key=lambda item: item["return"]) if complete_years else None

    calmar = cagr / abs(max_dd) if max_dd < -1e-12 else None

    out = {
        "cagr": round(cagr, 6),
        "real_cagr": round(real_cagr, 6),
        "std_dev": round(std_annual, 6),
        "sharpe": round(sharpe, 4) if sharpe is not None else None,
        "sortino": round(sortino, 4) if sortino is not None else None,
        "max_drawdown": round(max_dd, 6),
        "max_dd_start": max_dd_start,
        "max_dd_end": max_dd_end,
        "best_year": ({"year": best_year["year"], "return": best_year["return"]} if best_year else None),
        "worst_year": ({"year": worst_year["year"], "return": worst_year["return"]} if worst_year else None),
        "calmar": round(calmar, 4) if calmar is not None else None,
        "total_return": round(total_return, 6),
    }

    if has_cashflows and initial_amount is not None and initial_amount > 0:
        flows = [(_initial_xirr_date(dates).date(), -float(initial_amount))]
        for i in range(n_months):
            cf = float(monthly_cashflows[i])
            if cf != 0.0:
                flows.append((dates[i].date(), -cf))
        flows.append((dates[-1].date(), float(wealth[-1])))
        rate = _xirr_solve(flows)
        if rate is not None:
            out["xirr"] = round(rate, 6)
        else:
            out["xirr"] = None
        out["net_contributions"] = round(float(np.sum(monthly_cashflows)), 2)
        out["return_basis"] = "twr_with_xirr"
    else:
        out["return_basis"] = "twr"

    return out


def _compute_rolling_stats(
    dates: pd.DatetimeIndex,
    wealth: np.ndarray,
    monthly_returns: np.ndarray,
    cpi_series: np.ndarray,
    risk_free_rate: float,
    window_months: int,
    monthly_cashflows: np.ndarray | None = None,
    initial_amount: float | None = None,
) -> dict:
    n = len(wealth)
    rf_monthly = risk_free_rate / 12.0
    market_returns, _has_cashflows = _market_returns_from_cashflows(
        wealth,
        monthly_returns,
        monthly_cashflows,
        initial_amount,
    )
    out_dates: list[str] = []
    out_sharpe: list[float | None] = []
    out_cagr: list[float] = []
    out_dd: list[float] = []

    if n < window_months:
        return {
            "window_months": window_months,
            "dates": out_dates,
            "sharpe": out_sharpe,
            "real_cagr": out_cagr,
            "max_drawdown": out_dd,
        }

    for t in range(window_months - 1, n):
        ret_window = market_returns[t - window_months + 1 : t + 1]
        excess = ret_window - rf_monthly
        std = float(np.std(excess, ddof=1)) if len(excess) > 1 else 0.0
        sharpe = float(np.mean(excess) / std * np.sqrt(12)) if std > 1e-10 else None

        cpi_window = cpi_series[t - window_months + 1 : t + 1]
        inflate = float(np.prod(1.0 + cpi_window))
        nominal_growth = float(np.prod(1.0 + ret_window))
        real_growth = nominal_growth / inflate if inflate > 0 else 0.0
        years = window_months / 12.0
        real_cagr = real_growth ** (1.0 / years) - 1.0 if real_growth > 0 else -1.0

        _, dd_arr = _performance_drawdown(ret_window)
        dd = float(np.min(dd_arr)) if dd_arr.size else 0.0

        out_dates.append(str(dates[t].date()))
        out_sharpe.append(round(sharpe, 4) if sharpe is not None else None)
        out_cagr.append(round(real_cagr, 6))
        out_dd.append(round(dd, 6))

    return {
        "window_months": window_months,
        "dates": out_dates,
        "sharpe": out_sharpe,
        "real_cagr": out_cagr,
        "max_drawdown": out_dd,
    }


def _simulate_portfolio(
    total_returns: np.ndarray,
    price_returns: np.ndarray,
    cpi_series: np.ndarray,
    weights: np.ndarray,
    initial_amount: float,
    rebalance: str,
    cashflow_mode: str,
    cashflow_monthly: float,
    cashflow_inflate: bool,
    borrow_rate: float = 0.0,
    maintenance_margin: float = 0.25,
    margin_call_action: str = "deleverage",
    rebalance_spread_pct: float = 0.0,
    transaction_cost_fixed: float = 0.0,
    rebalance_threshold: float = 0.10,
    intra_month_proxy: bool = False,
    intra_month_multiplier: float = 1.5,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, dict, np.ndarray]:
    """Threshold rebalancing: Daryanani (2008), "Opportunistic Rebalancing"."""
    n_months = len(total_returns)
    w_gross = float(np.sum(np.abs(weights)))
    if np.any(weights < -1e-12):
        raise ValueError("Strategy backtest does not support short positions; use long-only weights")
    if w_gross < 1.0 - _EXPOSURE_TOLERANCE:
        raise ValueError(f"gross exposure must be at least 1.0, got {w_gross:.8f}")
    if w_gross > 1.0 + _EXPOSURE_TOLERANCE and borrow_rate <= 0:
        raise ValueError("gross exposure above 1.0 requires a positive borrow_rate")
    if abs(w_gross - 1.0) <= _EXPOSURE_TOLERANCE:
        weights = weights / w_gross
        w_gross = 1.0
    is_leveraged = w_gross > 1.0 + _EXPOSURE_TOLERANCE
    target_leverage = w_gross if is_leveraged else 1.0
    norm_weights = weights / w_gross if w_gross > 0 else weights

    if transaction_cost_fixed < 0 or not np.isfinite(transaction_cost_fixed):
        raise ValueError("transaction_cost_fixed must be finite and non-negative")

    event_costs = {name: 0.0 for name in _TRANSACTION_COST_EVENTS}
    event_orders = {name: 0 for name in _TRANSACTION_COST_EVENTS}
    spread_costs_total = 0.0
    fixed_costs_total = 0.0

    def record_cost(event: str, details: dict[str, float | int]) -> None:
        nonlocal spread_costs_total, fixed_costs_total
        spread = float(details["spread"])
        fixed = float(details["fixed"])
        event_costs[event] += spread + fixed
        event_orders[event] += int(details["order_count"])
        spread_costs_total += spread
        fixed_costs_total += fixed

    asset_values, initial_cost, initial_details = _rebalance_positions_with_costs(
        np.zeros_like(weights, dtype=float),
        initial_amount,
        weights,
        rebalance_spread_pct,
        transaction_cost_fixed,
    )
    record_cost("initial_purchases", initial_details)
    net_initial_equity = max(initial_amount - initial_cost, 0.0)
    initial_gross = float(np.sum(np.abs(asset_values)))
    debt = max(initial_gross - net_initial_equity, 0.0) if is_leveraged else 0.0

    wealth = np.zeros(n_months + 1)
    wealth[0] = initial_amount
    monthly_rets = np.zeros(n_months)
    monthly_income = np.zeros(n_months)
    monthly_cashflows = np.zeros(n_months)
    cum_cpi = 1.0

    pre_action_leverage_history = np.ones(n_months + 1)
    pre_action_leverage_history[0] = target_leverage if is_leveraged else 1.0
    month_end_leverage_history = np.ones(n_months + 1)
    month_end_leverage_history[0] = target_leverage if is_leveraged else 1.0
    margin_call_count = 0
    total_liquidated = 0.0
    cumulative_interest = 0.0
    max_pre_action_leverage_reached = target_leverage if is_leveraged else 1.0
    max_month_end_leverage_reached = target_leverage if is_leveraged else 1.0
    for t in range(n_months):
        cum_cpi *= 1.0 + cpi_series[t]
        equity_before = wealth[t]
        book_equity_before = net_initial_equity if t == 0 else equity_before
        margin_call_this_month = False

        total_ret_t = total_returns[t]
        price_ret_t = price_returns[t]

        div_ret = total_ret_t - price_ret_t
        if np.any(div_ret < -_NEGATIVE_DIVIDEND_TOLERANCE):
            bad = int(np.flatnonzero(div_ret < -_NEGATIVE_DIVIDEND_TOLERANCE)[0])
            raise ValueError(f"implied dividend return is negative for asset index {bad}: {float(div_ret[bad]):.8f}")
        income = float(np.sum(asset_values * np.maximum(div_ret, 0.0)))
        monthly_income[t] = income

        asset_values = asset_values * (1.0 + total_ret_t)
        gross = float(np.sum(np.abs(asset_values)))

        if is_leveraged:
            equity = gross - debt

            interest = debt * borrow_rate / 12.0
            cumulative_interest += interest
            asset_values, interest_sale, _interest_cost, interest_details = _sell_proportionally_for_cash(
                asset_values,
                interest,
                rebalance_spread_pct,
                transaction_cost_fixed,
            )
            record_cost("interest_funded_sales", interest_details)
            gross = float(np.sum(np.abs(asset_values)))
            if gross <= 0:
                asset_values[:] = 0.0
            equity = gross - debt

            actual_gross = book_equity_before + debt if (book_equity_before + debt) > 0 else 1.0
            port_ret = (gross / actual_gross - 1.0) if book_equity_before > 0 else 0.0

            if intra_month_proxy and port_ret < -0.02:
                intra_ret = max(port_ret * intra_month_multiplier, -1.0)
                scale = max((1.0 + intra_ret) / (1.0 + port_ret), 0.0) if abs(1.0 + port_ret) > 1e-10 else 0.0
                intra_gross = gross * scale
                intra_equity = intra_gross - debt
                intra_margin = intra_equity / intra_gross if intra_gross > 0 else 0.0
                intra_leverage = intra_gross / intra_equity if intra_equity > 0 else 0.0
                max_pre_action_leverage_reached = max(max_pre_action_leverage_reached, intra_leverage)
                if debt > _EXPOSURE_TOLERANCE and intra_margin < maintenance_margin:
                    margin_call_count += 1
                    margin_call_this_month = True
                    if intra_equity <= 0:
                        equity = 0.0
                        debt = 0.0
                        asset_values[:] = 0.0
                        gross = 0.0
                        sale = max(intra_gross, 0.0)
                        cost = 0.0
                        liquidation_details = {"spread": 0.0, "fixed": 0.0, "order_count": 0}
                    else:
                        call_target = 1.0 if margin_call_action == "deleverage" else min(2.0, target_leverage)
                        trough_values = asset_values * scale
                        trough_values, debt, equity, gross, sale, cost, liquidation_details = (
                            _liquidate_to_target_leverage_with_costs(
                                trough_values,
                                debt,
                                call_target,
                                rebalance_spread_pct,
                                transaction_cost_fixed,
                            )
                        )
                        asset_values = trough_values
                    total_liquidated += sale
                    record_cost("forced_liquidations", liquidation_details)
                    if intra_equity > 0:
                        recovery_factor = 1.0 / scale if scale > 0 else 0.0
                        asset_values *= recovery_factor
                        gross = float(np.sum(np.abs(asset_values)))
                        equity = gross - debt

            elif is_leveraged and debt > _EXPOSURE_TOLERANCE and gross > 0:
                margin_ratio = equity / gross
                if margin_ratio < maintenance_margin:
                    margin_call_count += 1
                    margin_call_this_month = True
                    if equity <= 0:
                        sale = max(gross, 0.0)
                        equity = 0.0
                        debt = 0.0
                        asset_values[:] = 0.0
                        gross = 0.0
                        cost = 0.0
                        liquidation_details = {"spread": 0.0, "fixed": 0.0, "order_count": 0}
                    else:
                        call_target = 1.0 if margin_call_action == "deleverage" else min(2.0, target_leverage)
                        asset_values, debt, equity, gross, sale, cost, liquidation_details = (
                            _liquidate_to_target_leverage_with_costs(
                                asset_values,
                                debt,
                                call_target,
                                rebalance_spread_pct,
                                transaction_cost_fixed,
                            )
                        )
                    total_liquidated += sale
                    record_cost("forced_liquidations", liquidation_details)

            if equity <= 0:
                equity = 0.0
                debt = 0.0
                asset_values[:] = 0.0
                gross = 0.0

            close_pre_action_lev = gross / equity if equity > 0 else 0.0
            pre_action_leverage_history[t + 1] = close_pre_action_lev
            max_pre_action_leverage_reached = max(max_pre_action_leverage_reached, close_pre_action_lev)

            total_val = equity
        else:
            total_val = float(np.sum(asset_values))
            pre_action_leverage_history[t + 1] = 1.0

        if cashflow_mode == "contribute" and cashflow_monthly > 0:
            contribution = cashflow_monthly * (cum_cpi if cashflow_inflate else 1.0)
            monthly_cashflows[t] = contribution
            invested_contribution, contribution_details = _purchase_proportionally_with_costs(
                contribution,
                norm_weights if is_leveraged else weights,
                rebalance_spread_pct,
                transaction_cost_fixed,
            )
            record_cost("contributions", contribution_details)
            if is_leveraged:
                asset_values += norm_weights * invested_contribution
                total_val += invested_contribution
                gross += invested_contribution
            else:
                asset_values += weights * invested_contribution
                total_val = float(np.sum(asset_values))
            gross = float(np.sum(np.abs(asset_values)))

        do_rebalance = False
        if margin_call_this_month:
            pass
        elif total_val > 0 and (
            (rebalance == "annual" and (t + 1) % 12 == 0) or (rebalance == "quarterly" and (t + 1) % 3 == 0)
        ):
            do_rebalance = True
        elif rebalance == "threshold" and total_val > 0:
            if is_leveraged and gross > 0:
                actual_lev = gross / total_val
                if abs(actual_lev - target_leverage) / target_leverage > rebalance_threshold:
                    do_rebalance = True
            elif not is_leveraged:
                current_w = asset_values / total_val
                max_drift = float(np.max(np.abs(current_w - weights)))
                if max_drift > rebalance_threshold:
                    do_rebalance = True

        if do_rebalance and total_val > 0:
            asset_values, cost, rebalance_details = _rebalance_positions_with_costs(
                asset_values,
                total_val,
                weights,
                rebalance_spread_pct,
                transaction_cost_fixed,
            )
            record_cost(
                "threshold_rebalances" if rebalance == "threshold" else "scheduled_rebalances",
                rebalance_details,
            )
            total_val = max(total_val - cost, 0.0)
            gross = float(np.sum(np.abs(asset_values)))
            if is_leveraged:
                debt = max(gross - total_val, 0.0)

        if is_leveraged:
            final_gross = float(np.sum(np.abs(asset_values)))
            month_end_leverage_history[t + 1] = final_gross / total_val if total_val > 0 else 0.0
            max_month_end_leverage_reached = max(max_month_end_leverage_reached, month_end_leverage_history[t + 1])
        else:
            month_end_leverage_history[t + 1] = 1.0

        monthly_rets[t] = (total_val / equity_before - 1.0) if equity_before > 0 else 0.0
        wealth[t + 1] = total_val

    market_returns, _ = _market_returns_from_cashflows(
        wealth[1:],
        monthly_rets,
        monthly_cashflows,
        initial_amount,
    )
    _, drawdown = _performance_drawdown(market_returns)

    accounting_info = _serialize_transaction_accounting(
        event_costs,
        event_orders,
        spread_costs_total,
        fixed_costs_total,
    )
    leverage_info: dict = accounting_info
    if is_leveraged:
        leverage_info.update(
            {
                "leverage_history": pre_action_leverage_history,
                "pre_action_leverage_history": pre_action_leverage_history,
                "month_end_leverage_history": month_end_leverage_history,
                "margin_call_count": margin_call_count,
                "total_liquidated": round(total_liquidated, 2),
                "cumulative_interest": round(cumulative_interest, 2),
                "max_leverage_reached": round(max_pre_action_leverage_reached, 4),
                "max_pre_action_leverage_reached": round(max_pre_action_leverage_reached, 4),
                "max_month_end_leverage_reached": round(max_month_end_leverage_reached, 4),
            }
        )

    return wealth[1:], monthly_rets, drawdown, monthly_income, leverage_info, monthly_cashflows


@dataclass
class _SimulatedPaths:
    is_leveraged: bool
    wealth: np.ndarray
    month_end_leverage: np.ndarray
    margin_call_count: np.ndarray
    total_liquidated: np.ndarray
    event_costs: dict[str, np.ndarray]
    event_orders: dict[str, np.ndarray]
    spread_costs: np.ndarray
    fixed_costs: np.ndarray


def _simulate_paths(
    total_returns: np.ndarray,
    cpi_series: np.ndarray,
    idx_matrix: np.ndarray,
    weights: np.ndarray,
    initial_amount: float,
    rebalance: str,
    cashflow_mode: str,
    cashflow_monthly: float,
    cashflow_inflate: bool,
    borrow_rate: float = 0.0,
    maintenance_margin: float = 0.25,
    margin_call_action: str = "deleverage",
    rebalance_spread_pct: float = 0.0,
    transaction_cost_fixed: float = 0.0,
    rebalance_threshold: float = 0.10,
    intra_month_proxy: bool = False,
    intra_month_multiplier: float = 1.5,
) -> _SimulatedPaths:
    weights = np.asarray(weights, dtype=float)
    n_paths, n_months = idx_matrix.shape
    w_gross = float(np.sum(np.abs(weights)))
    if np.any(weights < -1e-12):
        raise ValueError("Strategy backtest does not support short positions; use long-only weights")
    if w_gross < 1.0 - _EXPOSURE_TOLERANCE:
        raise ValueError(f"gross exposure must be at least 1.0, got {w_gross:.8f}")
    if w_gross > 1.0 + _EXPOSURE_TOLERANCE and borrow_rate <= 0:
        raise ValueError("gross exposure above 1.0 requires a positive borrow_rate")
    if abs(w_gross - 1.0) <= _EXPOSURE_TOLERANCE:
        weights = weights / w_gross
        w_gross = 1.0
    is_leveraged = w_gross > 1.0 + _EXPOSURE_TOLERANCE
    target_leverage = w_gross if is_leveraged else 1.0
    norm_weights = weights / w_gross if w_gross > 0 else weights
    if transaction_cost_fixed < 0 or not np.isfinite(transaction_cost_fixed):
        raise ValueError("transaction_cost_fixed must be finite and non-negative")

    event_costs = {name: np.zeros(n_paths) for name in _TRANSACTION_COST_EVENTS}
    event_orders = {name: np.zeros(n_paths, dtype=np.int64) for name in _TRANSACTION_COST_EVENTS}
    spread_costs = np.zeros(n_paths)
    fixed_costs = np.zeros(n_paths)
    all_paths = slice(None)
    failed = np.zeros(n_paths, dtype=bool)
    first_error: dict[int, str] = {}

    def stop_paths(rows: np.ndarray, message: str) -> None:
        for row in rows.tolist():
            first_error.setdefault(row, message)
        failed[rows] = True

    def record_cost(
        event: str,
        rows: np.ndarray | slice,
        spread: np.ndarray | float,
        fixed: np.ndarray | float,
        order_count: np.ndarray | int,
    ) -> None:
        event_costs[event][rows] += spread + fixed
        event_orders[event][rows] += order_count
        spread_costs[rows] += spread
        fixed_costs[rows] += fixed

    initial_positions, initial_cost, initial_details = _rebalance_positions_with_costs(
        np.zeros_like(weights, dtype=float),
        initial_amount,
        weights,
        rebalance_spread_pct,
        transaction_cost_fixed,
    )
    record_cost(
        "initial_purchases",
        all_paths,
        float(initial_details["spread"]),
        float(initial_details["fixed"]),
        int(initial_details["order_count"]),
    )
    net_initial_equity = max(initial_amount - initial_cost, 0.0)
    initial_gross = float(np.sum(np.abs(initial_positions)))
    debt = np.full(n_paths, max(initial_gross - net_initial_equity, 0.0) if is_leveraged else 0.0)
    asset_values = np.broadcast_to(initial_positions, (n_paths, len(weights))).copy()

    wealth = np.empty((n_paths, n_months + 1))
    wealth[:, 0] = initial_amount
    month_end_leverage = np.ones((n_paths, n_months + 1))
    month_end_leverage[:, 0] = target_leverage
    margin_call_count = np.zeros(n_paths, dtype=np.int64)
    total_liquidated = np.zeros(n_paths)
    contribute = cashflow_mode == "contribute" and cashflow_monthly > 0
    cum_cpi = np.ones(n_paths)
    call_target = 1.0 if margin_call_action == "deleverage" else min(2.0, target_leverage)

    for t in range(n_months):
        rows_t = idx_matrix[:, t]
        if contribute and cashflow_inflate:
            cum_cpi *= 1.0 + cpi_series[rows_t]
        book_equity_before = np.full(n_paths, net_initial_equity) if t == 0 else wealth[:, t]
        margin_call = np.zeros(n_paths, dtype=bool)

        asset_values = asset_values * (1.0 + total_returns[rows_t])
        gross = np.sum(np.abs(asset_values), axis=1)

        if is_leveraged:
            interest = debt * borrow_rate / 12.0
            asset_values, spread, fixed, orders = _sell_rows_for_cash(
                asset_values,
                interest,
                rebalance_spread_pct,
                transaction_cost_fixed,
            )
            record_cost("interest_funded_sales", all_paths, spread, fixed, orders)
            gross = np.sum(np.abs(asset_values), axis=1)
            asset_values[gross <= 0] = 0.0
            equity = gross - debt

            book_before = book_equity_before + debt
            actual_gross = np.where(book_before > 0, book_before, 1.0)
            port_ret = np.where(book_equity_before > 0, gross / actual_gross - 1.0, 0.0)

            proxied = port_ret < -0.02 if intra_month_proxy else np.zeros(n_paths, dtype=bool)
            if np.any(proxied):
                proxy_rows = np.flatnonzero(proxied)
                month_ret = port_ret[proxy_rows]
                intra_ret = np.maximum(month_ret * intra_month_multiplier, -1.0)
                scale = np.zeros(len(proxy_rows))
                valid = np.abs(1.0 + month_ret) > 1e-10
                scale[valid] = np.maximum((1.0 + intra_ret[valid]) / (1.0 + month_ret[valid]), 0.0)
                intra_gross = gross[proxy_rows] * scale
                intra_equity = intra_gross - debt[proxy_rows]
                intra_margin = np.zeros(len(proxy_rows))
                np.divide(intra_equity, intra_gross, out=intra_margin, where=intra_gross > 0)
                breach = (debt[proxy_rows] > _EXPOSURE_TOLERANCE) & (intra_margin < maintenance_margin)
                if np.any(breach):
                    call_rows = proxy_rows[breach]
                    call_scale = scale[breach]
                    margin_call_count[call_rows] += 1
                    margin_call[call_rows] = True
                    wiped = intra_equity[breach] <= 0
                    sale = np.maximum(intra_gross[breach], 0.0)
                    spread = np.zeros(len(call_rows))
                    fixed = np.zeros(len(call_rows))
                    orders = np.zeros(len(call_rows), dtype=np.int64)
                    wiped_rows = call_rows[wiped]
                    equity[wiped_rows] = 0.0
                    debt[wiped_rows] = 0.0
                    asset_values[wiped_rows] = 0.0
                    gross[wiped_rows] = 0.0
                    if not wiped.all():
                        kept = ~wiped
                        kept_rows = call_rows[kept]
                        kept_scale = call_scale[kept]
                        (
                            asset_values[kept_rows],
                            debt[kept_rows],
                            equity[kept_rows],
                            gross[kept_rows],
                            sale[kept],
                            spread[kept],
                            fixed[kept],
                            orders[kept],
                            unexecuted,
                        ) = _liquidate_rows_to_target_leverage(
                            asset_values[kept_rows] * kept_scale[:, None],
                            debt[kept_rows],
                            call_target,
                            rebalance_spread_pct,
                            transaction_cost_fixed,
                        )
                        stop_paths(kept_rows[unexecuted], _UNEXECUTED_LIQUIDATION)
                        recovery = np.zeros(len(kept_rows))
                        np.divide(1.0, kept_scale, out=recovery, where=kept_scale > 0)
                        asset_values[kept_rows] *= recovery[:, None]
                        gross[kept_rows] = np.sum(np.abs(asset_values[kept_rows]), axis=1)
                        equity[kept_rows] = gross[kept_rows] - debt[kept_rows]
                    total_liquidated[call_rows] += sale
                    record_cost("forced_liquidations", call_rows, spread, fixed, orders)

            checked = ~proxied & (debt > _EXPOSURE_TOLERANCE) & (gross > 0)
            margin_ratio = np.ones(n_paths)
            np.divide(equity, gross, out=margin_ratio, where=checked)
            breach = checked & (margin_ratio < maintenance_margin)
            if np.any(breach):
                call_rows = np.flatnonzero(breach)
                margin_call_count[call_rows] += 1
                margin_call[call_rows] = True
                wiped = equity[call_rows] <= 0
                sale = np.maximum(gross[call_rows], 0.0)
                spread = np.zeros(len(call_rows))
                fixed = np.zeros(len(call_rows))
                orders = np.zeros(len(call_rows), dtype=np.int64)
                wiped_rows = call_rows[wiped]
                equity[wiped_rows] = 0.0
                debt[wiped_rows] = 0.0
                asset_values[wiped_rows] = 0.0
                gross[wiped_rows] = 0.0
                if not wiped.all():
                    kept = ~wiped
                    kept_rows = call_rows[kept]
                    (
                        asset_values[kept_rows],
                        debt[kept_rows],
                        equity[kept_rows],
                        gross[kept_rows],
                        sale[kept],
                        spread[kept],
                        fixed[kept],
                        orders[kept],
                        unexecuted,
                    ) = _liquidate_rows_to_target_leverage(
                        asset_values[kept_rows],
                        debt[kept_rows],
                        call_target,
                        rebalance_spread_pct,
                        transaction_cost_fixed,
                    )
                    stop_paths(kept_rows[unexecuted], _UNEXECUTED_LIQUIDATION)
                total_liquidated[call_rows] += sale
                record_cost("forced_liquidations", call_rows, spread, fixed, orders)

            wiped = equity <= 0
            equity[wiped] = 0.0
            debt[wiped] = 0.0
            asset_values[wiped] = 0.0
            gross[wiped] = 0.0
            total_val = equity
        else:
            total_val = np.sum(asset_values, axis=1)

        if contribute:
            amount = np.broadcast_to(cashflow_monthly * (cum_cpi if cashflow_inflate else 1.0), (n_paths,))
            allocation = norm_weights if is_leveraged else weights
            intended = np.maximum(amount, 0.0)[:, None] * allocation[None, :]
            orders = np.count_nonzero(intended >= _MIN_EXECUTED_ORDER_NOTIONAL, axis=1)
            fixed = transaction_cost_fixed * orders
            unfunded = fixed > amount + 1e-12 * np.maximum(amount, 1.0)
            if np.any(unfunded):
                stop_paths(
                    np.flatnonzero(unfunded),
                    "Fixed transaction fees exceed the contribution available for investment",
                )
            invested = np.maximum(amount - fixed, 0.0) / (1.0 + rebalance_spread_pct)
            record_cost("contributions", all_paths, invested * rebalance_spread_pct, fixed, orders)
            asset_values += allocation[None, :] * invested[:, None]
            total_val = total_val + invested if is_leveraged else np.sum(asset_values, axis=1)
            gross = np.sum(np.abs(asset_values), axis=1)

        positive = total_val > 0
        if (rebalance == "annual" and (t + 1) % 12 == 0) or (rebalance == "quarterly" and (t + 1) % 3 == 0):
            do_rebalance = positive & ~margin_call
        elif rebalance == "threshold":
            if is_leveraged:
                actual_lev = np.zeros(n_paths)
                np.divide(gross, total_val, out=actual_lev, where=positive)
                drifted = (gross > 0) & (np.abs(actual_lev - target_leverage) / target_leverage > rebalance_threshold)
            else:
                current_w = np.zeros_like(asset_values)
                np.divide(asset_values, total_val[:, None], out=current_w, where=positive[:, None])
                drifted = np.max(np.abs(current_w - weights[None, :]), axis=1) > rebalance_threshold
            do_rebalance = positive & ~margin_call & drifted
        else:
            do_rebalance = np.zeros(n_paths, dtype=bool)
        do_rebalance &= ~failed
        if np.any(do_rebalance):
            equity_rows = total_val[do_rebalance]
            intended = equity_rows[:, None] * weights[None, :] - asset_values[do_rebalance]
            fees = transaction_cost_fixed * np.count_nonzero(np.abs(intended) >= _MIN_EXECUTED_ORDER_NOTIONAL, axis=1)
            unfunded = fees > equity_rows + 1e-12 * np.maximum(equity_rows, 1.0)
            if np.any(unfunded):
                unfunded_rows = np.flatnonzero(do_rebalance)[unfunded]
                stop_paths(unfunded_rows, "Fixed transaction fees exceed the equity available for the requested orders")
                do_rebalance[unfunded_rows] = False

        if np.any(do_rebalance):
            rebalanced, cost, details = _rebalance_positions_with_costs(
                asset_values[do_rebalance],
                total_val[do_rebalance],
                weights,
                rebalance_spread_pct,
                transaction_cost_fixed,
            )
            asset_values[do_rebalance] = rebalanced
            record_cost(
                "threshold_rebalances" if rebalance == "threshold" else "scheduled_rebalances",
                do_rebalance,
                details["spread"],
                details["fixed"],
                details["order_count"],
            )
            total_val[do_rebalance] = np.maximum(total_val[do_rebalance] - cost, 0.0)
            if is_leveraged:
                debt[do_rebalance] = np.maximum(np.sum(np.abs(rebalanced), axis=1) - total_val[do_rebalance], 0.0)

        if is_leveraged:
            final_gross = np.sum(np.abs(asset_values), axis=1)
            next_leverage = np.zeros(n_paths)
            np.divide(final_gross, total_val, out=next_leverage, where=total_val > 0)
            month_end_leverage[:, t + 1] = next_leverage
        wealth[:, t + 1] = total_val

    if first_error:
        raise BacktestInputError(first_error[min(first_error)])
    return _SimulatedPaths(
        is_leveraged=is_leveraged,
        wealth=wealth,
        month_end_leverage=month_end_leverage,
        margin_call_count=margin_call_count,
        total_liquidated=total_liquidated,
        event_costs=event_costs,
        event_orders=event_orders,
        spread_costs=spread_costs,
        fixed_costs=fixed_costs,
    )


def _mc_backtest_stream(
    total_returns: np.ndarray,
    price_returns: np.ndarray,
    cpi_series: np.ndarray,
    weights: np.ndarray,
    initial_amount: float,
    rebalance: str,
    cashflow_mode: str,
    cashflow_monthly: float,
    cashflow_inflate: bool,
    n_simulations: int,
    simulation_months: int,
    block_min: int,
    block_max: int,
    borrow_rate: float = 0.0,
    maintenance_margin: float = 0.25,
    margin_call_action: str = "deleverage",
    rebalance_spread_pct: float = 0.0,
    transaction_cost_fixed: float = 0.0,
    rebalance_threshold: float = 0.10,
    intra_month_proxy: bool = False,
    intra_month_multiplier: float = 1.5,
    seed: int = 42,
) -> Generator[dict[str, object], None, dict]:
    H = len(total_returns)
    rng = np.random.default_rng(seed)

    idx_matrix = generate_bootstrap_index_matrix(
        n_simulations,
        simulation_months,
        H,
        block_min,
        block_max,
        rng,
    )

    dividend_returns = total_returns - price_returns
    negative_dividend = dividend_returns < -_NEGATIVE_DIVIDEND_TOLERANCE
    if np.any(negative_dividend):
        sampled_negative = np.any(negative_dividend, axis=1)[idx_matrix]
        if np.any(sampled_negative):
            row = int(idx_matrix.flat[int(np.argmax(sampled_negative))])
            bad = int(np.flatnonzero(negative_dividend[row])[0])
            raise ValueError(
                f"implied dividend return is negative for asset index {bad}: {float(dividend_returns[row, bad]):.8f}"
            )

    wealth_all = np.empty((n_simulations, simulation_months + 1))
    margin_calls = np.zeros(n_simulations, dtype=np.int64)
    max_month_end_leverage = np.ones(n_simulations)
    transaction_costs = np.zeros(n_simulations)
    transaction_orders = np.zeros(n_simulations, dtype=np.int64)
    is_leveraged = False

    yield {
        "type": "progress",
        "phase": "montecarlo",
        "current": 0,
        "total": n_simulations,
    }

    for start in range(0, n_simulations, _MC_PATH_CHUNK):
        stop = min(start + _MC_PATH_CHUNK, n_simulations)
        paths = _simulate_paths(
            total_returns,
            cpi_series,
            idx_matrix[start:stop],
            weights,
            initial_amount,
            rebalance,
            cashflow_mode,
            cashflow_monthly,
            cashflow_inflate,
            borrow_rate=borrow_rate,
            maintenance_margin=maintenance_margin,
            margin_call_action=margin_call_action,
            rebalance_spread_pct=rebalance_spread_pct,
            transaction_cost_fixed=transaction_cost_fixed,
            rebalance_threshold=rebalance_threshold,
            intra_month_proxy=intra_month_proxy,
            intra_month_multiplier=intra_month_multiplier,
        )
        is_leveraged = paths.is_leveraged
        wealth_all[start:stop] = paths.wealth
        margin_calls[start:stop] = paths.margin_call_count
        max_month_end_leverage[start:stop] = np.max(paths.month_end_leverage, axis=1)
        for offset in range(stop - start):
            minor_units = sum(_money_units(paths.event_costs[name][offset]) for name in _TRANSACTION_COST_EVENTS)
            transaction_costs[start + offset] = minor_units / 100.0
        transaction_orders[start:stop] = sum(paths.event_orders[name] for name in _TRANSACTION_COST_EVENTS)
        yield {
            "type": "progress",
            "phase": "montecarlo",
            "current": stop,
            "total": n_simulations,
        }

    cpi_bootstrapped = cpi_series[idx_matrix]
    cum_cpi = np.cumprod(1.0 + cpi_bootstrapped, axis=1)
    cum_cpi_full = np.ones((n_simulations, simulation_months + 1))
    cum_cpi_full[:, 1:] = cum_cpi
    wealth_real = wealth_all / cum_cpi_full

    if cashflow_mode == "contribute" and cashflow_monthly > 0:
        if cashflow_inflate:
            real_monthly_contributions = np.full_like(cum_cpi, cashflow_monthly)
        else:
            real_monthly_contributions = cashflow_monthly / cum_cpi
        cumulative_contributions_real = np.empty_like(cum_cpi_full)
        cumulative_contributions_real[:, 0] = initial_amount
        cumulative_contributions_real[:, 1:] = initial_amount + np.cumsum(real_monthly_contributions, axis=1)
        median_cumulative_contributions_real = np.percentile(cumulative_contributions_real, 50, axis=0)
    else:
        median_cumulative_contributions_real = np.full(simulation_months + 1, initial_amount)

    percentiles = {}
    for p in [5, 10, 25, 50, 75, 90, 95]:
        pvals = np.percentile(wealth_real, p, axis=0)
        percentiles[f"p{p}"] = [round(float(v), 2) for v in pvals]

    sample_path_months = list(range(0, simulation_months + 1, 5))
    if sample_path_months[-1] != simulation_months:
        sample_path_months.append(simulation_months)
    sample_indices = rng.choice(n_simulations, size=min(15, n_simulations), replace=False)
    sample_paths = []
    for idx in sample_indices:
        path = wealth_real[idx]
        downsampled = [round(float(path[m]), 2) for m in sample_path_months]
        sample_paths.append(downsampled)

    result = {
        "percentiles": percentiles,
        "sample_paths": sample_paths,
        "sample_path_months": sample_path_months,
        "median_cumulative_contributions_real": [
            round(float(value), 2) for value in median_cumulative_contributions_real
        ],
        "n_simulations": n_simulations,
        "simulation_months": simulation_months,
        "seed": seed,
        "transaction_cost_summary": {
            "mean": round(float(np.mean(transaction_costs)), 2),
            "p10": round(float(np.percentile(transaction_costs, 10)), 2),
            "p50": round(float(np.percentile(transaction_costs, 50)), 2),
            "p90": round(float(np.percentile(transaction_costs, 90)), 2),
            "mean_order_count": round(float(np.mean(transaction_orders)), 2),
        },
    }

    if is_leveraged:
        result["mc_leverage_stats"] = {
            "margin_call_probability": round(float(np.mean(margin_calls > 0)), 4),
            "mean_margin_calls": round(float(np.mean(margin_calls)), 2),
            "max_margin_calls": int(np.max(margin_calls)),
            "max_leverage_reached": round(float(np.max(max_month_end_leverage)), 4),
        }

    return result


def _mc_backtest(
    total_returns: np.ndarray,
    price_returns: np.ndarray,
    cpi_series: np.ndarray,
    weights: np.ndarray,
    initial_amount: float,
    rebalance: str,
    cashflow_mode: str,
    cashflow_monthly: float,
    cashflow_inflate: bool,
    n_simulations: int,
    simulation_months: int,
    block_min: int,
    block_max: int,
    borrow_rate: float = 0.0,
    maintenance_margin: float = 0.25,
    margin_call_action: str = "deleverage",
    rebalance_spread_pct: float = 0.0,
    transaction_cost_fixed: float = 0.0,
    rebalance_threshold: float = 0.10,
    intra_month_proxy: bool = False,
    intra_month_multiplier: float = 1.5,
    seed: int = 42,
) -> dict:
    stream = _mc_backtest_stream(
        total_returns,
        price_returns,
        cpi_series,
        weights,
        initial_amount,
        rebalance,
        cashflow_mode,
        cashflow_monthly,
        cashflow_inflate,
        n_simulations,
        simulation_months,
        block_min,
        block_max,
        borrow_rate=borrow_rate,
        maintenance_margin=maintenance_margin,
        margin_call_action=margin_call_action,
        rebalance_spread_pct=rebalance_spread_pct,
        transaction_cost_fixed=transaction_cost_fixed,
        rebalance_threshold=rebalance_threshold,
        intra_month_proxy=intra_month_proxy,
        intra_month_multiplier=intra_month_multiplier,
        seed=seed,
    )
    while True:
        try:
            next(stream)
        except StopIteration as completed:
            return completed.value


class BacktestEngine:
    def __init__(self, data_dir: str, data_source: str = "yfinance", provider=None):
        self.data_dir = data_dir
        self._data_source = data_source
        self._provider = provider

    def run(self, config: BacktestConfig):
        cfg = config
        tickers = list(dict.fromkeys(tw.ticker for tw in cfg.weights))

        download_tickers = list(tickers)
        if cfg.compare_spy and "SPY" not in download_tickers:
            download_tickers.append("SPY")

        for t in download_tickers:
            download_ticker(t, self.data_dir, data_source=self._data_source, provider=self._provider)
        if cfg.denomination == "USD":
            download_cpi(self.data_dir)

        total_ret, price_ret, cpi_monthly = load_backtest_data(
            self.data_dir,
            tickers,
            self._data_source,
            cfg.denomination,
        )

        if cfg.start_year is not None:
            mask = total_ret.index.year >= cfg.start_year
            total_ret = total_ret[mask]
            price_ret = price_ret[mask]
            cpi_monthly = cpi_monthly[mask]
        if cfg.end_year is not None:
            mask = total_ret.index.year <= cfg.end_year
            total_ret = total_ret[mask]
            price_ret = price_ret[mask]
            cpi_monthly = cpi_monthly[mask]

        if len(total_ret) < 2:
            raise BacktestInputError("Not enough data for the selected backtest date range")

        dates = total_ret.index

        ticker_idx = {t: i for i, t in enumerate(tickers)}
        n_all = len(tickers)

        weights = np.zeros(n_all)
        for tw in cfg.weights:
            weights[ticker_idx[tw.ticker]] = tw.weight
        w_gross = float(np.sum(np.abs(weights)))
        leverage_warning = bool(w_gross > 1.0 + _EXPOSURE_TOLERANCE)

        total_arr = total_ret.values
        price_arr = price_ret.values
        cpi_arr = cpi_monthly.values

        yield {"type": "progress", "phase": "simulate", "detail": "Simulating portfolio..."}
        _borrow = cfg.borrow_rate if cfg.leverage_enabled else 0.0
        wealth, rets, dd, income, lev_info, monthly_cashflows = _simulate_portfolio(
            total_arr,
            price_arr,
            cpi_arr,
            weights,
            cfg.initial_amount,
            cfg.rebalance,
            cfg.cashflow_mode,
            cfg.cashflow_monthly,
            cfg.cashflow_inflate,
            borrow_rate=_borrow,
            maintenance_margin=cfg.maintenance_margin,
            margin_call_action=cfg.margin_call_action,
            rebalance_spread_pct=cfg.rebalance_spread_pct,
            transaction_cost_fixed=cfg.transaction_cost_fixed,
            rebalance_threshold=cfg.rebalance_threshold,
            intra_month_proxy=cfg.intra_month_proxy if cfg.leverage_enabled else False,
            intra_month_multiplier=cfg.intra_month_multiplier,
        )

        stats = _compute_stats(
            dates,
            wealth,
            rets,
            cpi_arr,
            cfg.risk_free_rate,
            monthly_cashflows=monthly_cashflows,
            initial_amount=cfg.initial_amount,
        )

        cum_cpi = np.cumprod(1.0 + cpi_arr)
        wealth_real = wealth / cum_cpi

        annual_income = []
        yearly_inc: dict[int, float] = {}
        yearly_months: dict[int, set[int]] = {}
        market_rets, _ = _market_returns_from_cashflows(
            wealth,
            rets,
            monthly_cashflows,
            cfg.initial_amount,
        )
        for i in range(len(dates)):
            yr = int(dates[i].year)
            yearly_inc[yr] = yearly_inc.get(yr, 0.0) + float(income[i])
            yearly_months.setdefault(yr, set()).add(int(dates[i].month))
        annual_returns = _annual_return_records(dates, market_rets)
        for yr in sorted(yearly_inc):
            months = yearly_months[yr]
            annual_income.append(
                {
                    "year": yr,
                    "income": round(yearly_inc[yr], 2),
                    "months": len(months),
                    "is_partial": months != set(range(1, 13)),
                }
            )

        comparisons = {}
        if cfg.compare_spy:
            if "SPY" in ticker_idx:
                spy_slice = (dates, total_ret[["SPY"]].values, price_ret[["SPY"]].values, cpi_arr)
            else:
                spy_total_ret, spy_price_ret, _ = load_backtest_data(
                    self.data_dir,
                    ["SPY"],
                    self._data_source,
                    cfg.denomination,
                )
                spy_slice = _comparison_slice(spy_total_ret, spy_price_ret, dates, cpi_arr, "SPY")

        if cfg.compare_spy:
            spy_dates, spy_total_arr, spy_price_arr, spy_cpi_arr = spy_slice
            spy_wealth, spy_rets, spy_dd, spy_income, spy_accounting, spy_cashflows = _simulate_portfolio(
                spy_total_arr,
                spy_price_arr,
                spy_cpi_arr,
                np.array([1.0]),
                cfg.initial_amount,
                cfg.rebalance,
                cfg.cashflow_mode,
                cfg.cashflow_monthly,
                cfg.cashflow_inflate,
                rebalance_spread_pct=cfg.rebalance_spread_pct,
                transaction_cost_fixed=cfg.transaction_cost_fixed,
                rebalance_threshold=cfg.rebalance_threshold,
            )
            spy_stats = _compute_stats(
                spy_dates,
                spy_wealth,
                spy_rets,
                spy_cpi_arr,
                cfg.risk_free_rate,
                monthly_cashflows=spy_cashflows,
                initial_amount=cfg.initial_amount,
            )
            spy_positions = dates.get_indexer(spy_dates)
            if np.any(spy_positions < 0):
                raise ValueError("SPY comparison dates are not a subset of the portfolio inflation history")
            spy_real = spy_wealth / cum_cpi[spy_positions]
            comparisons["SPY"] = {
                "wealth_nominal": _pad_comparison_values(dates, spy_dates, spy_wealth, 2),
                "wealth_real": _pad_comparison_values(dates, spy_dates, spy_real, 2),
                "drawdown": _pad_comparison_values(dates, spy_dates, spy_dd, 6),
                "stats": spy_stats,
                "history_start": str(spy_dates[0].date()),
                "history_end": str(spy_dates[-1].date()),
                "transaction_costs": spy_accounting.get("transaction_costs", 0.0),
                "transaction_cost_minor_units": spy_accounting.get("transaction_cost_minor_units", 0),
                "transaction_cost_breakdown": spy_accounting.get("transaction_cost_breakdown", {}),
                "transaction_cost_breakdown_minor_units": spy_accounting.get(
                    "transaction_cost_breakdown_minor_units",
                    {},
                ),
                "transaction_cost_components": spy_accounting.get("transaction_cost_components", {}),
                "transaction_cost_components_minor_units": spy_accounting.get(
                    "transaction_cost_components_minor_units",
                    {},
                ),
                "transaction_order_count": spy_accounting.get("transaction_order_count", 0),
                "transaction_order_breakdown": spy_accounting.get("transaction_order_breakdown", {}),
            }

        if cfg.compare_equal:
            eq_full = np.zeros(n_all)
            for t in tickers:
                eq_full[ticker_idx[t]] = 1.0 / len(tickers)
            eq_wealth, eq_rets, eq_dd, eq_income, eq_accounting, eq_cashflows = _simulate_portfolio(
                total_arr,
                price_arr,
                cpi_arr,
                eq_full,
                cfg.initial_amount,
                cfg.rebalance,
                cfg.cashflow_mode,
                cfg.cashflow_monthly,
                cfg.cashflow_inflate,
                rebalance_spread_pct=cfg.rebalance_spread_pct,
                transaction_cost_fixed=cfg.transaction_cost_fixed,
                rebalance_threshold=cfg.rebalance_threshold,
            )
            eq_stats = _compute_stats(
                dates,
                eq_wealth,
                eq_rets,
                cpi_arr,
                cfg.risk_free_rate,
                monthly_cashflows=eq_cashflows,
                initial_amount=cfg.initial_amount,
            )
            eq_real = eq_wealth / cum_cpi
            comparisons["Equal Weight"] = {
                "wealth_nominal": [round(float(v), 2) for v in eq_wealth],
                "wealth_real": [round(float(v), 2) for v in eq_real],
                "drawdown": [round(float(v), 6) for v in eq_dd],
                "stats": eq_stats,
                "history_start": str(dates[0].date()),
                "history_end": str(dates[-1].date()),
                "transaction_costs": eq_accounting.get("transaction_costs", 0.0),
                "transaction_cost_minor_units": eq_accounting.get("transaction_cost_minor_units", 0),
                "transaction_cost_breakdown": eq_accounting.get("transaction_cost_breakdown", {}),
                "transaction_cost_breakdown_minor_units": eq_accounting.get(
                    "transaction_cost_breakdown_minor_units",
                    {},
                ),
                "transaction_cost_components": eq_accounting.get("transaction_cost_components", {}),
                "transaction_cost_components_minor_units": eq_accounting.get(
                    "transaction_cost_components_minor_units",
                    {},
                ),
                "transaction_order_count": eq_accounting.get("transaction_order_count", 0),
                "transaction_order_breakdown": eq_accounting.get("transaction_order_breakdown", {}),
            }

        mc_result = None
        if cfg.monte_carlo:
            mc_result = yield from _mc_backtest_stream(
                total_arr,
                price_arr,
                cpi_arr,
                weights,
                cfg.initial_amount,
                cfg.rebalance,
                cfg.cashflow_mode,
                cfg.cashflow_monthly,
                cfg.cashflow_inflate,
                cfg.n_mc_simulations,
                cfg.mc_simulation_years * 12,
                cfg.mc_block_min,
                cfg.mc_block_max,
                borrow_rate=_borrow,
                maintenance_margin=cfg.maintenance_margin,
                margin_call_action=cfg.margin_call_action,
                rebalance_spread_pct=cfg.rebalance_spread_pct,
                transaction_cost_fixed=cfg.transaction_cost_fixed,
                rebalance_threshold=cfg.rebalance_threshold,
                intra_month_proxy=cfg.intra_month_proxy if cfg.leverage_enabled else False,
                intra_month_multiplier=cfg.intra_month_multiplier,
                seed=cfg.mc_seed,
            )

        result = {
            "dates": [str(d.date()) for d in dates],
            "wealth_nominal": [round(float(v), 2) for v in wealth],
            "wealth_real": [round(float(v), 2) for v in wealth_real],
            "drawdown": [round(float(v), 6) for v in dd],
            "annual_returns": annual_returns,
            "annual_income": annual_income,
            "stats": stats,
            "comparisons": comparisons,
            "leverage_warning": leverage_warning,
            "initial_amount": cfg.initial_amount,
            "data_source": self._data_source,
            "history_start": str(dates[0].date()),
            "history_end": str(dates[-1].date()),
            "estimated_cpi_months": (
                estimated_cpi_months(self.data_dir, dates[0], dates[-1]) if cfg.denomination == "USD" else []
            ),
            "transaction_costs": lev_info.get("transaction_costs", 0.0),
            "transaction_cost_minor_units": lev_info.get("transaction_cost_minor_units", 0),
            "transaction_cost_breakdown": lev_info.get("transaction_cost_breakdown", {}),
            "transaction_cost_breakdown_minor_units": lev_info.get("transaction_cost_breakdown_minor_units", {}),
            "transaction_cost_components": lev_info.get("transaction_cost_components", {}),
            "transaction_cost_components_minor_units": lev_info.get(
                "transaction_cost_components_minor_units",
                {},
            ),
            "transaction_order_count": lev_info.get("transaction_order_count", 0),
            "transaction_order_breakdown": lev_info.get("transaction_order_breakdown", {}),
            "transaction_cost_assumptions": {
                "spread_pct": cfg.rebalance_spread_pct,
                "fixed_per_order": cfg.transaction_cost_fixed,
                "fixed_fee_denomination": cfg.denomination,
                "minimum_order_notional": _MIN_EXECUTED_ORDER_NOTIONAL,
                "initial_purchases_charged": True,
                "terminal_liquidation_charged": False,
            },
        }

        if cfg.rolling_windows:
            result["rolling"] = [
                _compute_rolling_stats(
                    dates,
                    wealth,
                    rets,
                    cpi_arr,
                    cfg.risk_free_rate,
                    w,
                    monthly_cashflows=monthly_cashflows,
                    initial_amount=cfg.initial_amount,
                )
                for w in cfg.rolling_windows
                if w > 1
            ]

        if mc_result:
            result["mc_result"] = mc_result

        if cfg.leverage_enabled and w_gross > 1.0 + _EXPOSURE_TOLERANCE and lev_info:
            n_m = len(wealth)
            n_y = n_m / 12.0
            pre_action_lev_hist = lev_info.get("pre_action_leverage_history", lev_info["leverage_history"])
            month_end_lev_hist = lev_info["month_end_leverage_history"]
            result["leverage_stats"] = {
                "leverage_ratio": round(w_gross, 4),
                "borrow_rate": cfg.borrow_rate,
                "maintenance_margin": cfg.maintenance_margin,
                "cumulative_interest": lev_info.get("cumulative_interest", 0.0),
                "annualized_drag": round(lev_info.get("cumulative_interest", 0.0) / n_y / cfg.initial_amount, 6)
                if n_y > 0
                else 0.0,
                "margin_call_count": lev_info.get("margin_call_count", 0),
                "total_liquidated": lev_info.get("total_liquidated", 0.0),
                "max_leverage_reached": lev_info.get("max_leverage_reached", w_gross),
                "max_pre_action_leverage_reached": lev_info.get(
                    "max_pre_action_leverage_reached", lev_info.get("max_leverage_reached", w_gross)
                ),
                "max_month_end_leverage_reached": lev_info.get(
                    "max_month_end_leverage_reached", lev_info.get("max_leverage_reached", w_gross)
                ),
                "rebalance_costs": lev_info.get("rebalance_costs", 0.0),
                "transaction_costs": lev_info.get("transaction_costs", 0.0),
                "transaction_cost_breakdown": lev_info.get("transaction_cost_breakdown", {}),
                "transaction_cost_components": lev_info.get("transaction_cost_components", {}),
                "transaction_cost_components_minor_units": lev_info.get(
                    "transaction_cost_components_minor_units",
                    {},
                ),
                "transaction_order_count": lev_info.get("transaction_order_count", 0),
                "transaction_order_breakdown": lev_info.get("transaction_order_breakdown", {}),
                "leverage_history": [round(float(v), 4) for v in pre_action_lev_hist],
                "pre_action_leverage_history": [round(float(v), 4) for v in pre_action_lev_hist],
                "month_end_leverage_history": [round(float(v), 4) for v in month_end_lev_hist],
            }

        if cfg.leverage_enabled and cfg.rate_stress and w_gross > 1.0 + _EXPOSURE_TOLERANCE:
            yield {"type": "progress", "phase": "ratestress"}
            stress = {}
            for label, delta in [("base", 0.0), ("+200bps", 0.02), ("+400bps", 0.04)]:
                s_wealth, s_rets, _, _, s_lev, s_cashflows = _simulate_portfolio(
                    total_arr,
                    price_arr,
                    cpi_arr,
                    weights,
                    cfg.initial_amount,
                    cfg.rebalance,
                    cfg.cashflow_mode,
                    cfg.cashflow_monthly,
                    cfg.cashflow_inflate,
                    borrow_rate=cfg.borrow_rate + delta,
                    maintenance_margin=cfg.maintenance_margin,
                    margin_call_action=cfg.margin_call_action,
                    rebalance_spread_pct=cfg.rebalance_spread_pct,
                    transaction_cost_fixed=cfg.transaction_cost_fixed,
                    rebalance_threshold=cfg.rebalance_threshold,
                    intra_month_proxy=cfg.intra_month_proxy,
                    intra_month_multiplier=cfg.intra_month_multiplier,
                )
                s_stats = _compute_stats(
                    dates,
                    s_wealth,
                    s_rets,
                    cpi_arr,
                    cfg.risk_free_rate,
                    monthly_cashflows=s_cashflows,
                    initial_amount=cfg.initial_amount,
                )
                stress[label] = {
                    "rate": round(cfg.borrow_rate + delta, 4),
                    "stats": s_stats,
                    "final": round(float(s_wealth[-1]), 2),
                    "margin_calls": s_lev.get("margin_call_count", 0),
                    "transaction_costs": s_lev.get("transaction_costs", 0.0),
                }
            result["rate_stress"] = stress

        yield {"type": "result", "data": result}


if __name__ == "__main__":
    import sys
    import tempfile

    data_dir = sys.argv[1] if len(sys.argv) > 1 else None
    if data_dir is None:
        tmpdir = tempfile.mkdtemp()
        np.random.seed(42)
        n = 360
        dates = pd.date_range("1993-01-31", periods=n, freq="ME")
        for tkr, mu, sig in [
            ("SPY", 0.10 / 12, 0.18 / 12**0.5),
            ("GLD", 0.04 / 12, 0.14 / 12**0.5),
            ("EFA", 0.07 / 12, 0.16 / 12**0.5),
        ]:
            close = 100 * np.cumprod(1 + np.random.normal(mu, sig, n))
            dividend_return = np.maximum(np.random.normal(0.002, 0.001, n), 0.0)
            adj_close = close * np.cumprod(1 + dividend_return)
            ticker_path = _ticker_csv_write_path(tmpdir, tkr, "yfinance")
            pd.DataFrame(
                {
                    "Date": dates,
                    "Close": close,
                    "Adj Close": adj_close,
                    "Dividends": close * dividend_return,
                }
            ).to_csv(ticker_path, index=False)
            _write_ticker_manifest(ticker_path, tkr, "yfinance", STRATEGY_HISTORY_START, "USD")
        cpi_vals = 100 * np.cumprod(1 + np.random.normal(0.025 / 12, 0.002, n))
        pd.DataFrame({"Date": dates, "CPI": cpi_vals}).to_csv(_inflation_csv_write_path(tmpdir), index=False)
        data_dir = tmpdir

    cfg = BacktestConfig(
        initial_amount=600_000,
        weights=[TickerWeight("SPY", 0.6), TickerWeight("GLD", 0.2), TickerWeight("EFA", 0.2)],
        rebalance="annual",
        compare_spy=True,
        compare_equal=True,
        risk_free_rate=0.04,
    )
    engine = BacktestEngine(data_dir)
    r = None
    for msg in engine.run(cfg):
        if msg.get("type") == "result":
            r = msg["data"]
    print(f"History: {r['history_start']} → {r['history_end']}")
    print(f"CAGR: {r['stats']['cagr']:.2%}, Sharpe: {r['stats']['sharpe']:.2f}")
    print(f"Max DD: {r['stats']['max_drawdown']:.2%}")
    print(f"Annual returns: {len(r['annual_returns'])} years")
    print(f"Annual income: {len(r['annual_income'])} years")
    if "SPY" in r["comparisons"]:
        print(f"SPY CAGR: {r['comparisons']['SPY']['stats']['cagr']:.2%}")
    print("OK")
