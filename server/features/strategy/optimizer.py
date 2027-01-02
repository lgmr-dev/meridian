import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

import numpy as np
import pandas as pd
from scipy.cluster.hierarchy import leaves_list, linkage
from scipy.spatial.distance import pdist

from server.features.retirement.engine import generate_bootstrap_index_matrix, load_data, strategy_projection_seed
from server.features.strategy.backtest import (
    _MIN_EXECUTED_ORDER_NOTIONAL,
    _annual_return_records,
    _comparison_slice,
    _compute_rolling_stats,
    _compute_stats,
    _market_returns_from_cashflows,
    _pad_comparison_values,
    _simulate_paths,
    _simulate_portfolio,
    load_backtest_data,
    sortino_ratio,
)
from server.platform.market_data.downloads import (
    STRATEGY_HISTORY_START,
    _inflation_csv_write_path,
    _ticker_csv_write_path,
    _write_ticker_manifest,
    download_cpi,
    download_ticker,
    estimated_cpi_months,
)

if TYPE_CHECKING:
    from scipy.optimize import OptimizeResult

KELLY_MIN_GROWTH = 1e-12
OPTIMIZER_PROGRESS_MIN_INTERVAL_SECONDS = 0.1
PRESOLVE_ROUNDOFF = 1024.0 * np.finfo(float).eps


class _BootstrapProgressCadence:
    def __init__(self) -> None:
        self._last_emitted_at = time.monotonic()

    def due(self, completed: int, total: int) -> bool:
        now = time.monotonic()
        if completed != total and now - self._last_emitted_at < OPTIMIZER_PROGRESS_MIN_INTERVAL_SECONDS:
            return False
        self._last_emitted_at = now
        return True


class OptimizerInputError(ValueError):
    pass


def _gross_weight(weights: np.ndarray) -> float:
    return float(np.sum(np.abs(weights)))


def _net_excess_return(
    weights: np.ndarray,
    mean_ret: np.ndarray,
    risk_free_rate: float,
    borrow_rate: float,
) -> float:
    gross = _gross_weight(weights)
    if gross <= 1.0:
        return float(weights @ mean_ret - gross * risk_free_rate)
    return float(weights @ mean_ret - (gross - 1.0) * borrow_rate - risk_free_rate)


def _annual_cov(returns: np.ndarray) -> np.ndarray:
    cov = np.asarray(np.cov(returns, rowvar=False), dtype=float) * 12.0
    if cov.ndim == 0:
        return np.array([[float(cov)]])
    return cov


def _validate_covariance(
    cov: np.ndarray,
    *,
    context: str = "covariance",
    asset_names: list[str] | None = None,
) -> np.ndarray:
    arr = np.asarray(cov, dtype=float)
    if arr.ndim != 2 or arr.shape[0] != arr.shape[1]:
        raise ValueError(f"{context} must be a finite square matrix")
    if not np.isfinite(arr).all():
        raise ValueError(f"{context} contains non-finite values")
    if not np.allclose(arr, arr.T, rtol=1e-10, atol=1e-12):
        raise ValueError(f"{context} must be symmetric")
    zero_variance = np.flatnonzero(np.diag(arr) <= 1e-12)
    if zero_variance.size:
        if asset_names is not None and len(asset_names) == arr.shape[0]:
            assets = ", ".join(repr(asset_names[int(i)]) for i in zero_variance)
            raise ValueError(f"{context} has zero-variance asset(s): {assets}")
        indices = ", ".join(str(int(i)) for i in zero_variance)
        raise ValueError(f"{context} has zero-variance asset(s) at index {indices}")
    if arr.shape[0] > 1:
        eigenvalues = np.linalg.eigvalsh((arr + arr.T) / 2.0)
        if eigenvalues[0] <= 0 or np.linalg.matrix_rank(arr) < arr.shape[0]:
            raise ValueError(f"{context} is rank-deficient or ill-conditioned")
        condition = float(eigenvalues[-1] / eigenvalues[0])
        if not np.isfinite(condition) or condition > 1e10:
            raise ValueError(f"{context} is ill-conditioned (condition number {condition:.3g})")
    return arr


def _mean_shift_returns(returns: np.ndarray, annual_mean: np.ndarray) -> np.ndarray:
    return returns + (annual_mean / 12.0 - np.mean(returns, axis=0))


def _sanitize_correlation(corr: np.ndarray | float, n: int) -> np.ndarray:
    arr = np.asarray(corr, dtype=float)
    if arr.ndim == 0:
        if n != 1:
            raise ValueError(f"correlation shape {arr.shape} does not match ({n}, {n})")
        arr = np.ones((1, 1), dtype=float)
    if arr.shape != (n, n):
        raise ValueError(f"correlation shape {arr.shape} does not match ({n}, {n})")
    if not np.isfinite(arr).all():
        raise ValueError("correlation contains non-finite values; check for zero-variance assets")
    arr = (arr + arr.T) / 2.0
    if np.any(np.diag(arr) <= 0):
        raise ValueError("correlation has a non-positive diagonal")
    arr = np.clip(arr, -1.0, 1.0)
    np.fill_diagonal(arr, 1.0)
    return arr


def _corr_distance(corr: np.ndarray | float, n: int) -> tuple[np.ndarray, np.ndarray]:
    corr_clean = _sanitize_correlation(corr, n)
    dist = np.sqrt(0.5 * (1.0 - corr_clean))
    np.fill_diagonal(dist, 0.0)
    return corr_clean, dist


@dataclass
class AssetConstraint:
    ticker: str
    min_weight: float = 0.0
    max_weight: float = 1.0


@dataclass
class AssetGroup:
    name: str
    tickers: list[str] = field(default_factory=list)
    budget: float = 0.0
    min_weight: float = 0.0
    max_weight: float = 1.0


@dataclass
class BLView:
    """Black-Litterman view (He and Litterman, 1999; Idzorek, 2005)."""

    assets: list[tuple[str, float]] = field(default_factory=list)
    q: float = 0.0
    confidence: float = 0.5


@dataclass
class OptimizerConfig:
    """CVaR alpha: Rockafellar and Uryasev (2000). Black-Litterman tau and delta: He and Litterman (1999)."""

    tickers: list[str] = field(default_factory=list)
    constraints: list[AssetConstraint] = field(default_factory=list)
    groups: list[AssetGroup] = field(default_factory=list)
    objective: str = "sharpe"
    risk_free_rate: float = 0.04
    cvar_alpha: float = 0.05
    n_bootstrap: int = 2000
    block_min: int = 6
    block_max: int = 24
    random_seed: int = 42
    initial_amount: float = 600_000.0
    rebalance: str = "annual"
    start_year: int | None = None
    end_year: int | None = None
    compare_spy: bool = False
    compare_equal: bool = False
    hrp_kappa: float = 0.0
    projection_years: int = 0
    n_projections: int = 5000
    leverage_enabled: bool = False
    max_leverage: float = 1.5
    borrow_rate: float = 0.035
    maintenance_margin: float = 0.25
    margin_call_action: str = "deleverage"
    denomination: str = "USD"
    rebalance_spread_pct: float = 0.001
    transaction_cost_fixed: float = 0.0
    rebalance_threshold: float = 0.10
    intra_month_proxy: bool = True
    intra_month_multiplier: float = 1.5
    rate_stress: bool = False
    rolling_windows: list[int] = field(default_factory=list)
    bl_views: list[BLView] = field(default_factory=list)
    bl_tau: float = 0.05
    bl_risk_aversion: float = 2.5


def _apply_black_litterman(
    cov_annual: np.ndarray,
    views: list[BLView],
    tickers: list[str],
    *,
    risk_free_rate: float,
    delta: float = 2.5,
    tau: float = 0.05,
    w_market: np.ndarray | None = None,
    return_view_count: bool = False,
) -> tuple[np.ndarray, np.ndarray] | tuple[np.ndarray, np.ndarray, int]:
    """He and Litterman (1999), eq. 5; Idzorek (2005), section 4; Theil-Goldberger posterior covariance.

    The implied equilibrium excess return plus the risk-free rate gives the prior, in the total-return unit of the views.
    """
    n = len(tickers)
    if cov_annual.shape != (n, n):
        raise ValueError(f"cov_annual shape {cov_annual.shape} mismatches len(tickers)={n}")
    _validate_covariance(cov_annual, context="Black-Litterman covariance")

    if w_market is None:
        w_market = np.ones(n) / n
    elif w_market.shape != (n,):
        raise ValueError(f"w_market shape {w_market.shape} mismatches len(tickers)={n}")

    prior = risk_free_rate + delta * cov_annual @ w_market

    if not views:
        return (prior, cov_annual.copy(), 0) if return_view_count else (prior, cov_annual.copy())

    ticker_to_idx = {t: i for i, t in enumerate(tickers)}

    p_rows: list[np.ndarray] = []
    q_vals: list[float] = []
    omega_diag: list[float] = []
    for view in views:
        row = np.zeros(n)
        for ticker, weight in view.assets:
            idx = ticker_to_idx.get(ticker)
            if idx is None:
                raise ValueError(f"Black-Litterman view references unknown ticker {ticker!r}")
            row[idx] += weight
        if not np.any(row):
            raise ValueError("Black-Litterman view has zero net exposure")
        c = max(0.01, min(0.99, view.confidence))
        pkv = float(row @ cov_annual @ row)
        if pkv <= 0:
            raise ValueError("Black-Litterman view has zero variance under the supplied covariance")
        p_rows.append(row)
        q_vals.append(view.q)
        omega_diag.append((1.0 / c - 1.0) * tau * pkv)

    P = np.array(p_rows)
    Q = np.array(q_vals)
    omega_arr = np.array(omega_diag)

    tau_sigma = tau * cov_annual
    cond = float(np.linalg.cond(tau_sigma)) if tau_sigma.size else 0.0
    if not np.isfinite(cond) or cond > 1e10:
        raise ValueError(f"Black-Litterman posterior failed: prior covariance is ill-conditioned (cond={cond:.3g})")
    try:
        tau_sigma_inv = np.linalg.inv(tau_sigma)
    except np.linalg.LinAlgError as exc:
        raise ValueError("Black-Litterman posterior failed: prior covariance is singular") from exc
    omega_inv = np.diag(1.0 / np.maximum(omega_arr, 1e-12))

    m_inv = tau_sigma_inv + P.T @ omega_inv @ P
    try:
        M = np.linalg.inv(m_inv)
    except np.linalg.LinAlgError as exc:
        raise ValueError("Black-Litterman posterior failed: posterior precision is singular") from exc

    mu_bl = M @ (tau_sigma_inv @ prior + P.T @ omega_inv @ Q)
    sigma_bl = cov_annual + M
    if not np.isfinite(mu_bl).all() or not np.isfinite(sigma_bl).all():
        raise ValueError("Black-Litterman posterior failed: non-finite posterior")

    return (mu_bl, sigma_bl, len(p_rows)) if return_view_count else (mu_bl, sigma_bl)


def _empirical_cvar(returns: np.ndarray, alpha: float) -> float:
    """Rockafellar and Uryasev (2000) empirical CVaR."""
    n = returns.size
    if n == 0:
        raise ValueError("Cannot compute empirical CVaR from an empty return history")
    k = max(1, int(np.ceil(alpha * n)))
    sorted_returns = np.sort(returns)
    return float(-np.mean(sorted_returns[:k]))


def _group_indices(groups: list[AssetGroup], ticker_list: list[str]) -> list[tuple[AssetGroup, np.ndarray]]:
    ticker_to_idx = {ticker: i for i, ticker in enumerate(ticker_list)}
    if len(ticker_to_idx) != len(ticker_list):
        raise ValueError("Optimizer tickers must be unique")
    assigned: dict[str, str] = {}
    resolved: list[tuple[AssetGroup, np.ndarray]] = []
    for group in groups:
        if group.budget < 0 or group.min_weight < 0 or group.max_weight < 0:
            raise ValueError(f"Group {group.name!r} weights and budget must be non-negative")
        if group.max_weight != 1.0 and group.min_weight > group.max_weight + 1e-12:
            raise ValueError(f"Group {group.name!r} minimum exceeds maximum")
        budget_below_min = group.budget > 0 and group.budget < group.min_weight - 1e-12
        budget_above_explicit_max = (
            group.budget > 0 and group.max_weight != 1.0 and group.budget > group.max_weight + 1e-12
        )
        if budget_below_min or budget_above_explicit_max:
            raise ValueError(f"Group {group.name!r} exact budget conflicts with its min/max bounds")
        indices: list[int] = []
        for ticker in group.tickers:
            if ticker not in ticker_to_idx:
                raise ValueError(f"Group {group.name!r} references unknown ticker {ticker!r}")
            if ticker in assigned:
                raise ValueError(f"Ticker {ticker!r} belongs to multiple groups ({assigned[ticker]!r}, {group.name!r})")
            assigned[ticker] = group.name
            indices.append(ticker_to_idx[ticker])
        if indices:
            resolved.append((group, np.asarray(indices, dtype=int)))
    return resolved


def _group_constraints(
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    *,
    omit_exact_budget: AssetGroup | None = None,
) -> list[dict]:
    if not groups:
        return []
    if ticker_list is None:
        raise ValueError("ticker_list is required when groups are configured")
    constraints: list[dict] = []
    for group, idx in _group_indices(groups, ticker_list):
        if group.min_weight > 0:
            constraints.append(
                {"type": "ineq", "fun": lambda w, ix=idx, mn=group.min_weight: float(np.sum(w[ix]) - mn)}
            )
        if group.max_weight != 1.0:
            constraints.append(
                {"type": "ineq", "fun": lambda w, ix=idx, mx=group.max_weight: float(mx - np.sum(w[ix]))}
            )
        if group.budget > 0 and group is not omit_exact_budget:
            constraints.append(
                {"type": "eq", "fun": lambda w, ix=idx, target=group.budget: float(np.sum(w[ix]) - target)}
            )
    return constraints


def _redundant_exact_budget_group(
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    gross_target: float | None,
) -> AssetGroup | None:
    if gross_target is None or not groups or ticker_list is None:
        return None
    resolved_groups = _group_indices(groups, ticker_list)
    grouped_indices = {int(index) for _group, indices in resolved_groups for index in indices}
    if (
        resolved_groups
        and len(grouped_indices) == len(ticker_list)
        and all(group.budget > 0.0 for group, _indices in resolved_groups)
        and abs(sum(group.budget for group, _indices in resolved_groups) - gross_target) <= 1e-10
    ):
        return resolved_groups[-1][0]
    return None


def _independent_linear_rows(
    A_eq: np.ndarray,
    b_eq: np.ndarray,
    A_ub: np.ndarray,
    b_ub: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, bool] | None:
    """Golub and Van Loan (2013), Matrix Computations, 4th ed., section 5.4; Andersen and Andersen (1995), "Presolving in linear programming"."""
    from scipy.linalg import qr

    tolerance = 1e-9
    coefficient_scale = np.abs(A_ub).max(axis=1, initial=0.0)
    opposite = (
        np.abs(A_ub[:, None, :] + A_ub[None, :, :]).max(axis=2, initial=0.0)
        <= PRESOLVE_ROUNDOFF * np.maximum(coefficient_scale[:, None], coefficient_scale[None, :])
    ) & (np.abs(b_ub[:, None] + b_ub[None, :]) <= PRESOLVE_ROUNDOFF * (np.abs(b_ub[:, None]) + np.abs(b_ub[None, :])))
    paired = np.zeros(len(A_ub), dtype=bool)
    pair_rows: list[int] = []
    for first, second in zip(*np.nonzero(np.triu(opposite, 1))):
        if not paired[first] and not paired[second]:
            paired[first] = paired[second] = True
            pair_rows.append(int(first))
    A_eq = np.vstack((A_eq, A_ub[pair_rows]))
    b_eq = np.concatenate((b_eq, b_ub[pair_rows]))
    A_ub, b_ub = A_ub[~paired], b_ub[~paired]
    kept = np.zeros(0, dtype=int)
    basis = np.zeros((A_eq.shape[1], 0))
    if A_eq.size:
        q, r, pivots = qr(A_eq.T, mode="economic", pivoting=True)
        diagonal = np.abs(np.diag(r))
        rank = int(np.count_nonzero(diagonal > tolerance * diagonal.max()))
        kept = np.sort(pivots[:rank])
        basis = q[:, :rank]
    particular = np.zeros(A_eq.shape[1])
    if len(kept):
        particular = np.linalg.lstsq(A_eq[kept], b_eq[kept], rcond=None)[0]
    if np.any(np.abs(A_eq @ particular - b_eq) > tolerance):
        return None
    implied = np.linalg.norm(A_ub - A_ub @ basis @ basis.T, axis=1) <= tolerance * np.maximum(
        1.0, np.linalg.norm(A_ub, axis=1)
    )
    slack = b_ub[implied] - A_ub[implied] @ particular
    if np.any(slack < -tolerance):
        return None
    activity_scale = np.abs(b_ub[implied]) + np.abs(A_ub[implied]) @ np.abs(particular)
    degenerate = len(kept) < len(A_eq) or bool(np.any(slack <= PRESOLVE_ROUNDOFF * activity_scale))
    return A_eq[kept], b_eq[kept], A_ub[~implied], b_ub[~implied], degenerate


@dataclass(frozen=True)
class _LinearPresolve:
    free: np.ndarray
    fixed_weights: np.ndarray
    bounds: list[tuple[float, float]]
    rows: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None

    def weights(self, free_weights: np.ndarray) -> np.ndarray:
        weights = self.fixed_weights.copy()
        weights[self.free] = free_weights
        return weights

    def minimize(
        self,
        fun: Callable[[np.ndarray], float],
        x0: np.ndarray,
        *,
        jac: Callable[[np.ndarray], np.ndarray] | None = None,
        constraints: list[dict] | None = None,
    ) -> "OptimizeResult":
        from scipy.optimize import LinearConstraint, OptimizeResult, minimize

        if self.rows is None:
            return OptimizeResult(x=self.fixed_weights.copy(), success=False)
        if not len(self.free):
            return OptimizeResult(x=self.fixed_weights.copy(), success=True)
        A_eq, b_eq, A_ub, b_ub = self.rows
        reduced_constraints: list = []
        if len(A_eq):
            reduced_constraints.append(LinearConstraint(A_eq, b_eq, b_eq))
        if len(A_ub):
            reduced_constraints.append(LinearConstraint(A_ub, -np.inf, b_ub))
        for constraint in constraints or []:
            reduced_constraints.append(
                {"type": constraint["type"], "fun": lambda z, f=constraint["fun"]: f(self.weights(z))}
            )
        result = minimize(
            lambda z: fun(self.weights(z)),
            np.asarray(x0, dtype=float)[self.free],
            jac=None if jac is None else lambda z: jac(self.weights(z))[self.free],
            method="SLSQP",
            bounds=self.bounds,
            constraints=reduced_constraints,
            options={"ftol": 1e-12, "maxiter": 500},
        )
        return OptimizeResult(x=self.weights(result.x), success=result.success)


def _presolve_linear_constraints(
    A_ub: np.ndarray | None,
    b_ub: np.ndarray | None,
    A_eq: np.ndarray | None,
    b_eq: np.ndarray | None,
    bounds: list[tuple[float, float]],
) -> _LinearPresolve | None:
    """Andersen and Andersen (1995), section 3; roundoff bound: Higham (2002), Accuracy and Stability of Numerical Algorithms, 2nd ed., section 3.1."""
    tolerance = 1e-9
    n_assets = len(bounds)
    given_lower = np.array([bound[0] for bound in bounds], dtype=float)
    given_upper = np.array([bound[1] for bound in bounds], dtype=float)
    lower, upper = given_lower.copy(), given_upper.copy()
    fixed = lower == upper
    fixed_weights = np.where(fixed, lower, 0.0)
    degenerate = False
    A_ub = np.zeros((0, n_assets)) if A_ub is None else A_ub
    b_ub = np.zeros(0) if b_ub is None else b_ub
    A_eq = np.zeros((0, n_assets)) if A_eq is None else A_eq
    b_eq = np.zeros(0) if b_eq is None else b_eq

    first_pass = True
    while True:
        free = np.flatnonzero(~fixed)
        independent = _independent_linear_rows(
            A_eq[:, free],
            b_eq - A_eq @ fixed_weights,
            A_ub[:, free],
            b_ub - A_ub @ fixed_weights,
        )
        if independent is None:
            rows = None
            break
        degenerate |= first_pass and independent[4]
        first_pass = False
        rows = independent[:4]
        kept_eq, kept_eq_targets, kept_ub, kept_ub_targets = rows
        singleton = np.count_nonzero(kept_ub, axis=1) == 1
        for row in np.flatnonzero(singleton):
            column = int(np.flatnonzero(kept_ub[row])[0])
            limit = kept_ub_targets[row] / kept_ub[row, column]
            if kept_ub[row, column] > 0.0:
                upper[free[column]] = min(upper[free[column]], limit)
            else:
                lower[free[column]] = max(lower[free[column]], limit)
        free_lower, free_upper = lower[free], upper[free]
        if np.any(free_lower > free_upper + tolerance):
            rows = None
            break

        values = np.full(len(free), np.nan)
        bound_scale = PRESOLVE_ROUNDOFF * np.maximum(np.abs(free_lower), np.abs(free_upper))
        with np.errstate(invalid="ignore"):
            closed = np.isfinite(bound_scale) & (free_upper - free_lower <= bound_scale)
            on_given_lower = closed & (free_lower - given_lower[free] <= bound_scale)
            on_given_upper = closed & (given_upper[free] - free_upper <= bound_scale)
        degenerate |= bool(np.any(on_given_lower | on_given_upper))
        values[closed] = np.where(
            on_given_lower, given_lower[free], np.where(on_given_upper, given_upper[free], free_lower)
        )[closed]
        if len(kept_eq):
            basis = np.linalg.qr(kept_eq.T)[0]
            determined = np.linalg.norm(np.eye(len(free)) - basis @ basis.T, axis=1) <= tolerance
            if determined.any():
                solution = np.linalg.lstsq(kept_eq, kept_eq_targets, rcond=None)[0]
                if np.any(determined & ((solution < free_lower - tolerance) | (solution > free_upper + tolerance))):
                    rows = None
                    break
                value_scale = PRESOLVE_ROUNDOFF * (np.abs(kept_eq_targets).sum() + np.abs(solution))
                at_lower = determined & (solution - free_lower <= value_scale)
                at_upper = determined & (free_upper - solution <= value_scale)
                degenerate |= bool(np.any(at_lower | at_upper))
                values[determined] = np.where(at_lower, free_lower, np.where(at_upper, free_upper, solution))[
                    determined
                ]

        if np.isnan(values).all():
            candidates = np.vstack((kept_ub[~singleton], kept_eq, -kept_eq))
            targets = np.concatenate((kept_ub_targets[~singleton], kept_eq_targets, -kept_eq_targets))
            positive, negative = candidates > 0.0, candidates < 0.0
            extreme = np.where(positive, free_lower, free_upper)
            bounded = ~np.any((positive | negative) & ~np.isfinite(extreme), axis=1)
            terms = candidates * np.where(np.isfinite(extreme), extreme, 0.0)
            slack = targets - terms.sum(axis=1)
            if np.any(bounded & (slack < -tolerance)):
                rows = None
                break
            forcing = (
                bounded
                & np.any(positive | negative, axis=1)
                & (slack <= PRESOLVE_ROUNDOFF * (np.abs(targets) + np.abs(terms).sum(axis=1)))
            )
            if not forcing.any():
                break
            degenerate = True
            for row in np.flatnonzero(forcing):
                forced = (positive[row] | negative[row]) & np.isnan(values)
                values[forced] = extreme[row, forced]
        settled = ~np.isnan(values)
        fixed[free[settled]] = True
        fixed_weights[free[settled]] = values[settled]

    if rows is not None and not degenerate:
        return None
    free = np.flatnonzero(~fixed)
    return _LinearPresolve(
        free=free,
        fixed_weights=fixed_weights,
        bounds=[bounds[int(index)] for index in free],
        rows=rows,
    )


def _weights_are_feasible(
    weights: np.ndarray,
    bounds: list[tuple[float, float]] | None,
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    *,
    gross_range: tuple[float, float] | None = None,
    tolerance: float = 1e-8,
) -> bool:
    w = np.asarray(weights, dtype=float)
    if not np.isfinite(w).all() or np.any(w < -tolerance):
        return False
    if bounds is not None:
        if len(bounds) != len(w):
            return False
        for value, (lower, upper) in zip(w, bounds, strict=True):
            if value < lower - tolerance or value > upper + tolerance:
                return False
    gross = _gross_weight(w)
    if gross_range is not None and not (gross_range[0] - tolerance <= gross <= gross_range[1] + tolerance):
        return False
    if groups:
        if ticker_list is None:
            return False
        try:
            resolved = _group_indices(groups, ticker_list)
        except ValueError:
            return False
        for group, idx in resolved:
            total = float(np.sum(w[idx]))
            if group.min_weight > 0 and total < group.min_weight - tolerance:
                return False
            if group.max_weight != 1.0 and total > group.max_weight + tolerance:
                return False
            if group.budget > 0 and abs(total - group.budget) > tolerance:
                return False
    return True


def _joint_weight_uncertainty(
    weights_arr: np.ndarray,
    tickers: list[str],
    bounds: list[tuple[float, float]],
    groups: list[AssetGroup] | None,
    gross_range: tuple[float, float],
) -> tuple[dict, dict[str, np.ndarray]]:
    allocations = np.asarray(weights_arr, dtype=float)
    if allocations.ndim != 2 or allocations.shape[0] == 0 or allocations.shape[1] != len(tickers):
        raise ValueError("Bootstrap weight matrix must be non-empty and aligned to tickers")
    if not np.isfinite(allocations).all():
        raise ValueError("Bootstrap weight matrix contains non-finite values")

    centered = allocations - np.mean(allocations, axis=0)
    _u, singular_values, vh = np.linalg.svd(centered, full_matrices=False)
    total_variation = float(np.sum(singular_values**2))
    if total_variation <= 1e-24:
        scores = np.zeros(len(allocations), dtype=float)
        explained_variance_ratio = 0.0
    else:
        axis = vh[0].copy()
        pivot = int(np.argmax(np.abs(axis)))
        if axis[pivot] < 0:
            axis *= -1.0
        scores = centered @ axis
        explained_variance_ratio = float(singular_values[0] ** 2 / total_variation)

    definitions = (
        ("pc1_p10", "p10", 0.10),
        ("pc1_median", "median", 0.50),
        ("pc1_p90", "p90", 0.90),
    )
    scenarios: dict[str, np.ndarray] = {}
    scenario_metadata: dict[str, dict] = {}
    for scenario_name, legacy_field, quantile in definitions:
        target_score = float(np.quantile(scores, quantile))
        bootstrap_index = int(np.argmin(np.abs(scores - target_score)))
        portfolio = allocations[bootstrap_index].copy()
        if not _weights_are_feasible(
            portfolio,
            bounds,
            groups,
            tickers if groups else None,
            gross_range=gross_range,
            tolerance=2e-6,
        ):
            raise ValueError(f"Bootstrap uncertainty scenario {scenario_name!r} violates final constraints")
        scenarios[scenario_name] = portfolio
        scenario_metadata[scenario_name] = {
            "legacy_field": legacy_field,
            "pc1_score_quantile": quantile,
            "bootstrap_index": bootstrap_index,
            "pc1_score": float(scores[bootstrap_index]),
            "gross_exposure": _gross_weight(portfolio),
            "weights": {ticker: float(portfolio[i]) for i, ticker in enumerate(tickers)},
        }

    metadata = {
        "method": "observed_bootstrap_portfolios_by_pc1_score",
        "description": (
            "Complete observed feasible bootstrap allocations nearest the 10th, 50th, and 90th "
            "percentiles of first-principal-component scores; not componentwise asset quantiles."
        ),
        "pc1_explained_variance_ratio": explained_variance_ratio,
        "scenarios": scenario_metadata,
    }
    return metadata, scenarios


def _validate_group_feasibility(
    groups: list[AssetGroup],
    ticker_list: list[str],
    bounds: list[tuple[float, float]],
    gross_range: tuple[float, float],
) -> None:
    resolved = _group_indices(groups, ticker_list)
    grouped = {int(i) for _, idx in resolved for i in idx}
    for group, idx in resolved:
        if group.budget <= 0:
            continue
        minimum = float(sum(bounds[int(i)][0] for i in idx))
        maximum = float(sum(bounds[int(i)][1] for i in idx))
        if not (minimum - 1e-10 <= group.budget <= maximum + 1e-10):
            raise ValueError(f"Group {group.name!r} exact budget is infeasible under asset bounds")

    auto_remainder = any(group.budget == 0 for group, _ in resolved) or len(grouped) < len(ticker_list)
    explicit_total = float(sum(group.budget for group, _ in resolved if group.budget > 0))
    if explicit_total > gross_range[1] + 1e-10:
        raise ValueError("Exact group budgets exceed maximum gross exposure")
    if not auto_remainder and not (gross_range[0] - 1e-10 <= explicit_total <= gross_range[1] + 1e-10):
        raise ValueError("Exhaustive exact group budgets are incompatible with required gross exposure")


def _kelly_domain_seed(
    returns_matrix: np.ndarray,
    bounds: list[tuple[float, float]],
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    gross_range: tuple[float, float],
    borrow_rate: float,
) -> np.ndarray | None:
    from scipy.optimize import linprog

    n_assets = returns_matrix.shape[1]
    gross_min, gross_max = gross_range
    if returns_matrix.size == 0 or n_assets != len(bounds) or gross_min > gross_max + 1e-12:
        return None
    regimes: list[tuple[float, float, float]] = []
    lending_max = min(gross_max, 1.0)
    if gross_min <= lending_max + 1e-12:
        regimes.append((gross_min, lending_max, 0.0))
    borrowing_min = max(gross_min, 1.0)
    if borrowing_min <= gross_max + 1e-12:
        regimes.append((borrowing_min, gross_max, borrow_rate / 12.0))

    resolved_groups = _group_indices(groups, ticker_list) if groups and ticker_list is not None else []
    candidates: list[tuple[float, np.ndarray]] = []
    for regime_min, regime_max, monthly_financing_rate in regimes:
        gross_row = np.ones(n_assets, dtype=float)
        upper_rows: list[np.ndarray] = []
        upper_targets: list[float] = []
        equality_rows: list[np.ndarray] = []
        equality_targets: list[float] = []
        if regime_max - regime_min <= 1e-10:
            equality_rows.append(np.append(gross_row, 0.0))
            equality_targets.append((regime_min + regime_max) / 2.0)
        else:
            upper_rows.extend((np.append(-gross_row, 0.0), np.append(gross_row, 0.0)))
            upper_targets.extend((-regime_min, regime_max))

        for group, indices in resolved_groups:
            row = np.zeros(n_assets, dtype=float)
            row[indices] = 1.0
            extended = np.append(row, 0.0)
            if group.min_weight > 0.0:
                upper_rows.append(-extended)
                upper_targets.append(-group.min_weight)
            if group.max_weight != 1.0:
                upper_rows.append(extended)
                upper_targets.append(group.max_weight)
            if group.budget > 0.0:
                equality_rows.append(extended)
                equality_targets.append(group.budget)

        financed_coefficients = returns_matrix - monthly_financing_rate
        for sample in financed_coefficients:
            upper_rows.append(np.append(-sample, 1.0))
            upper_targets.append(1.0 + monthly_financing_rate)

        objective = np.zeros(n_assets + 1, dtype=float)
        objective[-1] = -1.0
        result = linprog(
            objective,
            A_ub=np.asarray(upper_rows) if upper_rows else None,
            b_ub=np.asarray(upper_targets) if upper_targets else None,
            A_eq=np.asarray(equality_rows) if equality_rows else None,
            b_eq=np.asarray(equality_targets) if equality_targets else None,
            bounds=[(max(float(lower), 0.0), float(upper)) for lower, upper in bounds] + [(None, None)],
            method="highs",
        )
        if not result.success:
            continue
        weights = np.asarray(result.x[:-1], dtype=float)
        if not _weights_are_feasible(
            weights,
            bounds,
            groups,
            ticker_list,
            gross_range=(regime_min, regime_max),
            tolerance=2e-7,
        ):
            continue
        borrow_monthly = max(_gross_weight(weights) - 1.0, 0.0) * borrow_rate / 12.0
        minimum_growth = float(np.min(1.0 + returns_matrix @ weights - borrow_monthly))
        if minimum_growth > KELLY_MIN_GROWTH:
            candidates.append((minimum_growth, weights))

    if not candidates:
        return None
    return max(candidates, key=lambda item: (item[0], -_gross_weight(item[1])))[1]


def _optimize_fixed_gross_sharpe(
    mean_ret: np.ndarray,
    cov: np.ndarray,
    rf: float,
    bounds: list[tuple[float, float]],
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    gross_target: float,
    borrow_rate: float,
    _feasible_seed: np.ndarray,
    _omit_exact_budget: AssetGroup | None,
) -> np.ndarray | None:
    """Schaible (1974) transformation, Z. Oper. Res. 18."""
    financing_rate = rf if gross_target <= 1.0 + 1e-12 else borrow_rate
    return _optimize_positive_sharpe_regime(
        mean_ret,
        cov,
        rf,
        bounds,
        groups,
        ticker_list,
        (gross_target, gross_target),
        financing_rate,
    )


def _optimize_positive_sharpe_regime(
    mean_ret: np.ndarray,
    cov: np.ndarray,
    rf: float,
    bounds: list[tuple[float, float]],
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    gross_range: tuple[float, float],
    financing_rate: float,
) -> np.ndarray | None:
    """Schaible (1974) transformation, Z. Oper. Res. 18."""
    from scipy.optimize import Bounds, LinearConstraint, OptimizeResult, linprog, minimize

    n = len(mean_ret)
    gross_min, gross_max = gross_range
    if n == 0 or gross_min > gross_max + 1e-12:
        return None
    resolved_groups = _group_indices(groups, ticker_list) if groups and ticker_list is not None else []
    collapsed_gross = gross_max - gross_min <= 1e-10
    gross_target = (gross_min + gross_max) / 2.0 if collapsed_gross else None
    redundant_budget = _redundant_exact_budget_group(groups, ticker_list, gross_target)
    excess_coefficients = mean_ret - financing_rate
    excess_intercept = financing_rate - rf

    equality_rows: list[np.ndarray] = []
    equality_targets: list[float] = []
    upper_rows: list[np.ndarray] = []
    upper_targets: list[float] = []
    gross_row = np.ones(n, dtype=float)
    if gross_target is not None:
        equality_rows.append(gross_row)
        equality_targets.append(gross_target)
    else:
        upper_rows.extend((-gross_row, gross_row))
        upper_targets.extend((-gross_min, gross_max))
    for group, indices in resolved_groups:
        row = np.zeros(n, dtype=float)
        row[indices] = 1.0
        if group.min_weight > 0.0:
            upper_rows.append(-row)
            upper_targets.append(-float(group.min_weight))
        if group.max_weight != 1.0:
            upper_rows.append(row)
            upper_targets.append(float(group.max_weight))
        if group.budget > 0.0 and group is not redundant_budget:
            equality_rows.append(row)
            equality_targets.append(float(group.budget))
    maximum_return = linprog(
        -excess_coefficients,
        A_ub=np.asarray(upper_rows) if upper_rows else None,
        b_ub=np.asarray(upper_targets) if upper_targets else None,
        A_eq=np.asarray(equality_rows) if equality_rows else None,
        b_eq=np.asarray(equality_targets) if equality_targets else None,
        bounds=[(max(float(lower), 0.0), float(upper)) for lower, upper in bounds],
        method="highs",
    )
    if not maximum_return.success:
        return None
    seed = np.asarray(maximum_return.x, dtype=float)
    seed_excess = float(seed @ excess_coefficients + excess_intercept)
    if seed_excess <= 1e-12:
        return None

    scale = 1.0 / seed_excess
    transformed_seed = np.concatenate((seed * scale, np.array([scale])))
    transformed_equality_rows = [np.concatenate((excess_coefficients, np.array([excess_intercept])))]
    transformed_equality_targets = [1.0]
    lower_rows: list[np.ndarray] = []
    lower_targets: list[float] = []
    transformed_upper_targets: list[float] = []

    if gross_target is not None:
        transformed_equality_rows.append(np.concatenate((np.ones(n, dtype=float), np.array([-gross_target]))))
        transformed_equality_targets.append(0.0)
    else:
        minimum_gross_row = np.concatenate((np.ones(n, dtype=float), np.array([-gross_min])))
        lower_rows.append(minimum_gross_row)
        lower_targets.append(0.0)
        transformed_upper_targets.append(np.inf)
        maximum_gross_row = np.concatenate((np.ones(n, dtype=float), np.array([-gross_max])))
        lower_rows.append(maximum_gross_row)
        lower_targets.append(-np.inf)
        transformed_upper_targets.append(0.0)

    for group, indices in resolved_groups:
        row = np.zeros(n + 1, dtype=float)
        row[indices] = 1.0
        if group.min_weight > 0.0:
            minimum_row = row.copy()
            minimum_row[-1] = -group.min_weight
            lower_rows.append(minimum_row)
            lower_targets.append(0.0)
            transformed_upper_targets.append(np.inf)
        if group.max_weight != 1.0:
            maximum_row = row.copy()
            maximum_row[-1] = -group.max_weight
            lower_rows.append(maximum_row)
            lower_targets.append(-np.inf)
            transformed_upper_targets.append(0.0)
        if group.budget > 0.0 and group is not redundant_budget:
            budget_row = row.copy()
            budget_row[-1] = -group.budget
            transformed_equality_rows.append(budget_row)
            transformed_equality_targets.append(0.0)

    for index, (lower, upper) in enumerate(bounds):
        if lower > 0.0:
            lower_row = np.zeros(n + 1, dtype=float)
            lower_row[index] = 1.0
            lower_row[-1] = -lower
            lower_rows.append(lower_row)
            lower_targets.append(0.0)
            transformed_upper_targets.append(np.inf)
        if np.isfinite(upper):
            upper_row = np.zeros(n + 1, dtype=float)
            upper_row[index] = 1.0
            upper_row[-1] = -upper
            lower_rows.append(upper_row)
            lower_targets.append(-np.inf)
            transformed_upper_targets.append(0.0)

    transformed_constraints = [
        LinearConstraint(
            np.asarray(transformed_equality_rows),
            np.asarray(transformed_equality_targets),
            np.asarray(transformed_equality_targets),
        )
    ]
    if lower_rows:
        transformed_constraints.append(
            LinearConstraint(
                np.asarray(lower_rows),
                np.asarray(lower_targets),
                np.asarray(transformed_upper_targets),
            )
        )
    symmetric_cov = (cov + cov.T) / 2.0

    def transformed_variance(values: np.ndarray) -> float:
        scaled_weights = values[:-1]
        return float(scaled_weights @ symmetric_cov @ scaled_weights)

    def transformed_gradient(values: np.ndarray) -> np.ndarray:
        return np.concatenate((2.0 * symmetric_cov @ values[:-1], np.array([0.0])))

    presolve = _presolve_linear_constraints(
        *_cml_linear_problem(mean_ret, bounds, gross_range, financing_rate, groups, ticker_list)
    )
    if presolve is None:
        result = minimize(
            transformed_variance,
            transformed_seed,
            jac=transformed_gradient,
            method="SLSQP",
            bounds=Bounds(np.zeros(n + 1), np.full(n + 1, np.inf)),
            constraints=transformed_constraints,
            options={"ftol": 1e-12, "maxiter": 500},
        )
    else:
        if presolve.rows is None:
            return None
        columns = np.append(presolve.free, n)
        substitution = np.zeros((n + 1, len(columns)))
        substitution[columns, np.arange(len(columns))] = 1.0
        substitution[:n, -1] += presolve.fixed_weights
        inequality_rows = np.asarray(lower_rows, dtype=float).reshape(-1, n + 1) @ substitution
        inequality_lower = np.asarray(lower_targets, dtype=float)
        inequality_upper = np.asarray(transformed_upper_targets, dtype=float)
        has_lower = np.isfinite(inequality_lower)
        has_upper = np.isfinite(inequality_upper)
        rows = _independent_linear_rows(
            np.asarray(transformed_equality_rows) @ substitution,
            np.asarray(transformed_equality_targets, dtype=float),
            np.vstack((inequality_rows[has_upper], -inequality_rows[has_lower])),
            np.concatenate((inequality_upper[has_upper], -inequality_lower[has_lower])),
        )
        if rows is None:
            return None
        A_eq, b_eq, A_ub, b_ub, _degenerate = rows
        reduced_constraints = [LinearConstraint(A_eq, b_eq, b_eq)]
        if len(A_ub):
            reduced_constraints.append(LinearConstraint(A_ub, -np.inf, b_ub))
        reduced = minimize(
            lambda values: transformed_variance(substitution @ values),
            transformed_seed[columns],
            jac=lambda values: substitution.T @ transformed_gradient(substitution @ values),
            method="SLSQP",
            bounds=Bounds(np.zeros(len(columns)), np.full(len(columns), np.inf)),
            constraints=reduced_constraints,
            options={"ftol": 1e-12, "maxiter": 500},
        )
        result = OptimizeResult(x=substitution @ reduced.x, success=reduced.success)
    scale = float(result.x[-1])
    if not result.success or not np.isfinite(scale) or scale <= 0.0:
        return None
    weights = np.asarray(result.x[:-1] / scale, dtype=float)
    final_excess = float(weights @ excess_coefficients + excess_intercept)
    return (
        weights
        if final_excess > 1e-10
        and _weights_are_feasible(
            weights,
            bounds,
            groups,
            ticker_list,
            gross_range=gross_range,
            tolerance=2e-7,
        )
        else None
    )


def _maximize_positive_empirical_sortino(
    returns_matrix: np.ndarray,
    bounds: list[tuple[float, float]],
    gross_range: tuple[float, float],
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    borrow_rate: float,
) -> "OptimizeResult | None":
    """Boyd and Vandenberghe (2004), Convex Optimization, section 3.2; Schaible (1974), Z. Oper. Res. 18."""
    from scipy.optimize import Bounds, LinearConstraint, OptimizeResult, linprog, minimize

    n_months, n_assets = returns_matrix.shape
    gross_min, gross_max = gross_range
    regimes: list[tuple[tuple[float, float], float]] = []
    if gross_min <= 1.0 + 1e-12:
        regimes.append(((gross_min, min(gross_max, 1.0)), 0.0))
    if gross_max > 1.0 + 1e-12:
        regimes.append(((max(gross_min, 1.0), gross_max), borrow_rate / 12.0))

    positive_mean = False
    candidates: list[tuple[float, np.ndarray]] = []
    for regime_range, financing_rate in regimes:
        financed = returns_matrix - financing_rate
        mean_coefficients = financed.mean(axis=0)
        A_ub, b_ub, A_eq, b_eq, weight_bounds = _cml_linear_problem(
            mean_coefficients, bounds, regime_range, financing_rate, groups, ticker_list
        )
        maximum_mean = linprog(
            -mean_coefficients,
            A_ub=A_ub,
            b_ub=b_ub,
            A_eq=A_eq,
            b_eq=b_eq,
            bounds=weight_bounds,
            method="highs",
        )
        if not maximum_mean.success:
            continue
        seed = np.asarray(maximum_mean.x, dtype=float)
        seed_mean = float(seed @ mean_coefficients + financing_rate)
        if seed_mean <= 1e-12:
            continue
        positive_mean = True

        no_downside = linprog(
            -mean_coefficients,
            A_ub=np.vstack(([] if A_ub is None else [A_ub]) + [-financed]),
            b_ub=np.concatenate(([] if b_ub is None else [b_ub]) + [np.full(n_months, financing_rate)]),
            A_eq=A_eq,
            b_eq=b_eq,
            bounds=weight_bounds,
            method="highs",
        )
        if (
            no_downside.success
            and float(no_downside.x @ mean_coefficients + financing_rate) > 1e-12
            and sortino_ratio(financed @ no_downside.x + financing_rate) is None
        ):
            return OptimizeResult(x=seed, success=False)

        presolve = _presolve_linear_constraints(A_ub, b_ub, A_eq, b_eq, weight_bounds)
        if presolve is None:
            free = np.arange(n_assets)
            fixed_weights = np.zeros(n_assets)
            free_bounds = weight_bounds
            reduced_eq = np.zeros((0, n_assets)) if A_eq is None else A_eq
            reduced_eq_targets = np.zeros(0) if b_eq is None else b_eq
            reduced_ub = np.zeros((0, n_assets)) if A_ub is None else A_ub
            reduced_ub_targets = np.zeros(0) if b_ub is None else b_ub
        elif presolve.rows is None:
            continue
        else:
            free, fixed_weights, free_bounds = presolve.free, presolve.fixed_weights, presolve.bounds
            reduced_eq, reduced_eq_targets, reduced_ub, reduced_ub_targets = presolve.rows

        weights = fixed_weights.copy()
        if len(free):
            transformed_returns = np.column_stack((financed[:, free], financed @ fixed_weights + financing_rate))
            seed_downside = np.minimum(transformed_returns @ np.append(seed[free], 1.0), 0.0)
            unit = float(seed_downside @ seed_downside)
            if unit <= 0.0:
                return OptimizeResult(x=seed, success=False)
            bound_rows: list[np.ndarray] = []
            for position, (lower, upper) in enumerate(free_bounds):
                if np.isfinite(upper):
                    row = np.zeros(len(free) + 1)
                    row[position], row[-1] = 1.0, -upper
                    bound_rows.append(row)
                if lower > 0.0:
                    row = np.zeros(len(free) + 1)
                    row[position], row[-1] = -1.0, lower
                    bound_rows.append(row)
            upper_rows = np.vstack(
                [np.column_stack((reduced_ub, -reduced_ub_targets))] + [row[None, :] for row in bound_rows]
            )
            mean_row = transformed_returns.mean(axis=0)
            mean_norm = float(np.linalg.norm(mean_row))
            rows = _independent_linear_rows(
                np.vstack((mean_row / mean_norm, np.column_stack((reduced_eq, -reduced_eq_targets)))),
                np.concatenate(([seed_mean / mean_norm], np.zeros(len(reduced_eq)))),
                upper_rows,
                np.zeros(len(upper_rows)),
            )
            if rows is None:
                continue
            transformed_eq, transformed_eq_targets, transformed_ub, transformed_ub_targets, _degenerate = rows
            constraints = [LinearConstraint(transformed_eq, transformed_eq_targets, transformed_eq_targets)]
            if len(transformed_ub):
                constraints.append(LinearConstraint(transformed_ub, -np.inf, transformed_ub_targets))

            def downside(values: np.ndarray, returns: np.ndarray = transformed_returns, scale: float = unit) -> float:
                shortfall = np.maximum(-(returns @ values), 0.0)
                return float(shortfall @ shortfall) / scale

            def downside_gradient(
                values: np.ndarray, returns: np.ndarray = transformed_returns, scale: float = unit
            ) -> np.ndarray:
                return -2.0 / scale * (returns.T @ np.maximum(-(returns @ values), 0.0))

            result = minimize(
                downside,
                np.append(seed[free], 1.0),
                jac=downside_gradient,
                method="SLSQP",
                bounds=Bounds(np.zeros(len(free) + 1), np.full(len(free) + 1, np.inf)),
                constraints=constraints,
                options={"ftol": 1e-12, "maxiter": 500},
            )
            scale = float(result.x[-1])
            if not result.success or not np.isfinite(scale) or scale <= 0.0:
                continue
            weights[free] = result.x[:-1] / scale
        score = sortino_ratio(returns_matrix @ weights - max(_gross_weight(weights) - 1.0, 0.0) * borrow_rate / 12.0)
        if score is not None and _weights_are_feasible(
            weights, bounds, groups, ticker_list, gross_range=regime_range, tolerance=2e-7
        ):
            candidates.append((score, weights))

    if not positive_mean:
        return None
    if not candidates:
        return OptimizeResult(x=np.zeros(n_assets), success=False)
    return OptimizeResult(x=max(candidates, key=lambda item: (item[0], -_gross_weight(item[1])))[1], success=True)


def _minimize_empirical_cvar(
    returns_matrix: np.ndarray,
    bounds: list[tuple[float, float]],
    gross_range: tuple[float, float],
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    borrow_rate: float,
    alpha: float,
) -> np.ndarray | None:
    """Rockafellar and Uryasev (2000), "Optimization of conditional value-at-risk", Journal of Risk 2(3): 21-41."""
    from scipy.optimize import linprog

    n_months, n_assets = returns_matrix.shape
    tail_count = max(1, int(np.ceil(alpha * n_months)))
    A_ub, b_ub, A_eq, b_eq, weight_bounds = _cml_linear_problem(
        np.zeros(n_assets),
        bounds,
        gross_range,
        0.0,
        groups,
        ticker_list,
    )
    n_auxiliary = 2 + n_months
    loss_rows = np.hstack(
        [
            -returns_matrix,
            -np.ones((n_months, 1)),
            np.full((n_months, 1), borrow_rate / 12.0),
            -np.eye(n_months),
        ]
    )
    borrow_row = np.concatenate([np.ones(n_assets), [0.0, -1.0], np.zeros(n_months)])
    upper_rows = [loss_rows, borrow_row[None, :]]
    upper_targets = [np.zeros(n_months), np.ones(1)]
    if A_ub is not None:
        upper_rows.append(np.hstack([A_ub, np.zeros((len(A_ub), n_auxiliary))]))
        upper_targets.append(b_ub)
    objective = np.concatenate([np.zeros(n_assets), [1.0, 0.0], np.full(n_months, 1.0 / tail_count)])
    solution = linprog(
        objective,
        A_ub=np.vstack(upper_rows),
        b_ub=np.concatenate(upper_targets),
        A_eq=None if A_eq is None else np.hstack([A_eq, np.zeros((len(A_eq), n_auxiliary))]),
        b_eq=b_eq,
        bounds=weight_bounds + [(None, None), (0.0, None)] + [(0.0, None)] * n_months,
        method="highs",
    )
    if not solution.success:
        return None
    return np.asarray(solution.x[:n_assets], dtype=float)


def _optimize_single(
    mean_ret: np.ndarray,
    cov: np.ndarray,
    rf: float,
    bounds: list[tuple[float, float]],
    objective: str,
    returns_matrix: np.ndarray | None = None,
    groups: list["AssetGroup"] | None = None,
    ticker_list: list[str] | None = None,
    leverage_range: tuple[float, float] | None = None,
    borrow_rate: float = 0.0,
    cvar_alpha: float = 0.05,
) -> np.ndarray | None:
    """Sortino and Price (1994): the Sortino objective uses MAR 0."""
    from scipy.optimize import OptimizeResult, minimize, minimize_scalar

    n = len(mean_ret)
    if n == 0:
        return None
    if n == 1:
        lower, upper = bounds[0]
        gross_range = leverage_range if leverage_range is not None else (1.0, 1.0)
        lower = max(lower, gross_range[0])
        upper = min(upper, gross_range[1])
        exact_target: float | None = None
        if groups:
            if ticker_list is None:
                raise ValueError("ticker_list is required when groups are configured")
            for group, idx in _group_indices(groups, ticker_list):
                if 0 not in idx:
                    continue
                if group.min_weight > 0:
                    lower = max(lower, group.min_weight)
                if group.max_weight != 1.0:
                    upper = min(upper, group.max_weight)
                if group.budget > 0:
                    exact_target = group.budget
        if exact_target is not None:
            lower = max(lower, exact_target)
            upper = min(upper, exact_target)
        if lower > upper + 1e-10:
            return None

        def scalar_objective(weight: float) -> float:
            borrow_monthly = max(weight - 1.0, 0.0) * borrow_rate / 12.0
            borrow_annual = max(weight - 1.0, 0.0) * borrow_rate
            if objective == "sharpe":
                variance = float(cov[0, 0])
                if not np.isfinite(variance) or variance <= 1e-20:
                    return np.inf
                volatility = abs(weight) * np.sqrt(variance)
                if volatility < 1e-10:
                    return np.inf
                net_return = weight * mean_ret[0] - borrow_annual
                score = (net_return - rf) / volatility
                return -float(score) if np.isfinite(score) else np.inf
            if objective == "sortino":
                if returns_matrix is not None:
                    if returns_matrix.size == 0:
                        return np.inf
                    score = sortino_ratio(returns_matrix[:, 0] * weight - borrow_monthly, annualize=True)
                    return -float(score) if score is not None and np.isfinite(score) else np.inf
                variance = float(cov[0, 0])
                if not np.isfinite(variance) or variance <= 1e-20:
                    return np.inf
                downside = abs(weight) * np.sqrt(variance)
                if downside < 1e-10:
                    return np.inf
                score = (weight * mean_ret[0] - borrow_annual) / downside
                return -float(score) if np.isfinite(score) else np.inf
            if objective == "kelly":
                if returns_matrix is not None:
                    growth = 1.0 + returns_matrix[:, 0] * weight - borrow_monthly
                    if growth.size == 0 or np.any(growth <= KELLY_MIN_GROWTH):
                        return np.inf
                    return -float(np.mean(np.log(growth)))
                return -float(weight * mean_ret[0] - max(weight - 1.0, 0.0) * borrow_rate - weight**2 * cov[0, 0] / 2.0)
            if objective == "cvar":
                if returns_matrix is None or returns_matrix.size == 0:
                    return np.inf
                value = _empirical_cvar(returns_matrix[:, 0] * weight - borrow_monthly, cvar_alpha)
                return float(value) if value is not None else np.inf
            return np.inf

        candidates = [lower, upper]
        if lower <= 1.0 <= upper:
            candidates.append(1.0)
        if objective == "sortino" and returns_matrix is not None:
            sample = np.asarray(returns_matrix[:, 0], dtype=float)
            if sample.size == 0 or not np.isfinite(sample).all():
                return None
            borrow_monthly = borrow_rate / 12.0
            critical_points = {float(lower), float(upper)}
            if lower <= 1.0 <= upper:
                critical_points.add(1.0)
            if borrow_monthly > 0:
                for monthly_return in sample:
                    denominator = borrow_monthly - float(monthly_return)
                    if denominator <= 0:
                        continue
                    breakpoint = borrow_monthly / denominator
                    if max(lower, 1.0) < breakpoint < upper:
                        critical_points.add(float(breakpoint))
            ordered_points = sorted(critical_points)
            candidates.extend(ordered_points)

            mean_slope = float(np.mean(sample) - borrow_monthly)
            slopes = sample - borrow_monthly
            for interval_lower, interval_upper in zip(ordered_points[:-1], ordered_points[1:], strict=True):
                if interval_upper - interval_lower <= 1e-12:
                    continue
                midpoint = (interval_lower + interval_upper) / 2.0
                if midpoint <= 1.0:
                    continue
                net_midpoint = slopes * midpoint + borrow_monthly
                active = net_midpoint < 0.0
                if not np.any(active):
                    return None
                q2 = float(np.mean(np.where(active, slopes**2, 0.0)))
                q1 = float(np.mean(np.where(active, slopes * borrow_monthly, 0.0)))
                q0 = float(np.mean(np.where(active, borrow_monthly**2, 0.0)))
                coefficient = mean_slope * q1 - borrow_monthly * q2
                constant = mean_slope * q0 - borrow_monthly * q1
                if abs(coefficient) > 1e-18:
                    stationary = -constant / coefficient
                    if interval_lower < stationary < interval_upper:
                        candidates.append(float(stationary))

            probe_points = ordered_points + [
                (interval_lower + interval_upper) / 2.0
                for interval_lower, interval_upper in zip(ordered_points[:-1], ordered_points[1:], strict=True)
            ]
            if any(weight > 1e-12 and not np.isfinite(scalar_objective(weight)) for weight in probe_points):
                return None
        if objective == "kelly" and exact_target is None:
            intervals = [(lower, min(upper, 1.0)), (max(lower, 1.0), upper)]
            for interval_lower, interval_upper in intervals:
                if interval_upper - interval_lower <= 1e-12:
                    continue
                scalar_result = minimize_scalar(
                    scalar_objective,
                    bounds=(interval_lower, interval_upper),
                    method="bounded",
                    options={"xatol": 1e-12, "maxiter": 500},
                )
                if scalar_result.success:
                    candidates.append(float(scalar_result.x))
        candidates = sorted(set(candidates))
        best_weight = min(candidates, key=lambda weight: (scalar_objective(weight), weight))
        if not np.isfinite(scalar_objective(best_weight)):
            return None
        result_weight = np.array([best_weight], dtype=float)
        if objective == "sharpe" and _net_excess_return(result_weight, mean_ret, rf, borrow_rate) <= 1e-10:
            return None
        return (
            result_weight
            if _weights_are_feasible(
                result_weight,
                bounds,
                groups,
                ticker_list,
                gross_range=gross_range,
                tolerance=2e-7,
            )
            else None
        )

    gross_target: float | None = None
    if leverage_range is not None:
        lo, hi = leverage_range
        if lo <= hi and hi - lo <= 1e-10:
            gross_target = (lo + hi) / 2.0
            w0 = np.ones(n) / n * gross_target
            constraints = [
                {"type": "eq", "fun": lambda w, target=gross_target: _gross_weight(w) - target},
            ]
        else:
            w0 = np.ones(n) / n * (lo + hi) / 2
            constraints = [
                {"type": "ineq", "fun": lambda w, _lo=lo: _gross_weight(w) - _lo},
                {"type": "ineq", "fun": lambda w, _hi=hi: _hi - _gross_weight(w)},
            ]
    else:
        gross_target = 1.0
        w0 = np.ones(n) / n
        constraints = [{"type": "eq", "fun": lambda w: _gross_weight(w) - 1.0}]

    redundant_exact_budget = _redundant_exact_budget_group(groups, ticker_list, gross_target)
    constraints.extend(_group_constraints(groups, ticker_list, omit_exact_budget=redundant_exact_budget))

    gross_range = leverage_range if leverage_range is not None else (1.0, 1.0)
    presolve = (
        None
        if objective == "cvar"
        else _presolve_linear_constraints(
            *_cml_linear_problem(np.zeros(n), bounds, gross_range, 0.0, groups, ticker_list)
        )
    )
    if objective != "cvar":
        seed = w0.copy()
        if presolve is None:
            projection = minimize(
                lambda w: float(np.sum((w - seed) ** 2)),
                seed,
                method="SLSQP",
                bounds=bounds,
                constraints=constraints,
                options={"ftol": 1e-12, "maxiter": 500},
            )
        else:
            projection = presolve.minimize(lambda w: float(np.sum((w - seed) ** 2)), seed)
        if not projection.success or not _weights_are_feasible(
            projection.x,
            bounds,
            groups,
            ticker_list,
            gross_range=gross_range,
            tolerance=2e-7,
        ):
            return None
        w0 = projection.x

    if objective == "sharpe" and gross_target is not None:
        return _optimize_fixed_gross_sharpe(
            mean_ret,
            cov,
            rf,
            bounds,
            groups,
            ticker_list,
            gross_target,
            borrow_rate,
            w0,
            redundant_exact_budget,
        )

    if objective == "sharpe" and leverage_range is not None:
        lo, hi = leverage_range
        candidates: list[np.ndarray] = []
        if lo <= 1.0 + 1e-12:
            lending = _optimize_positive_sharpe_regime(
                mean_ret,
                cov,
                rf,
                bounds,
                groups,
                ticker_list,
                (lo, min(hi, 1.0)),
                rf,
            )
            if lending is not None:
                candidates.append(lending)
        if hi >= 1.0 - 1e-12:
            borrowing = _optimize_positive_sharpe_regime(
                mean_ret,
                cov,
                rf,
                bounds,
                groups,
                ticker_list,
                (max(lo, 1.0), hi),
                borrow_rate,
            )
            if borrowing is not None:
                candidates.append(borrowing)
        if not candidates:
            return None

        def candidate_key(weights: np.ndarray) -> tuple[float, float]:
            volatility = float(np.sqrt(weights @ cov @ weights))
            score = _net_excess_return(weights, mean_ret, rf, borrow_rate) / volatility
            return score, -_gross_weight(weights)

        return max(candidates, key=candidate_key)

    _borrow = borrow_rate

    if objective == "sharpe":

        def neg_sharpe(w):
            port_ret = w @ mean_ret
            borrow_cost = max(_gross_weight(w) - 1.0, 0.0) * _borrow
            port_vol = np.sqrt(w @ cov @ w)
            if port_vol < 1e-10:
                return 0.0
            return -(port_ret - rf - borrow_cost) / port_vol

        result = minimize(
            neg_sharpe,
            w0,
            method="SLSQP",
            bounds=bounds,
            constraints=constraints,
            options={"ftol": 1e-12, "maxiter": 500},
        )
    elif objective == "kelly":

        def kelly_growth(w: np.ndarray) -> np.ndarray:
            if returns_matrix is None:
                raise ValueError("Sample Kelly growth requires a returns matrix")
            borrow_monthly = max(_gross_weight(w) - 1.0, 0.0) * _borrow / 12.0
            return 1.0 + returns_matrix @ w - borrow_monthly

        def neg_kelly(w: np.ndarray) -> float:
            if returns_matrix is not None:
                growth = kelly_growth(w)
                if np.any(growth <= KELLY_MIN_GROWTH):
                    return np.inf
                return -float(np.mean(np.log(growth)))
            port_ret = w @ mean_ret
            borrow_cost = max(_gross_weight(w) - 1.0, 0.0) * _borrow
            port_var = w @ cov @ w
            return -float(port_ret - borrow_cost - port_var / 2.0)

        kelly_constraints = constraints
        domain_constraints: list[dict] = []
        if returns_matrix is not None:
            domain_seed = _kelly_domain_seed(
                returns_matrix,
                bounds,
                groups,
                ticker_list,
                gross_range,
                _borrow,
            )
            if domain_seed is None:
                return None
            w0 = domain_seed
            domain_constraints = [
                {
                    "type": "ineq",
                    "fun": lambda w: kelly_growth(w) - KELLY_MIN_GROWTH,
                },
            ]
            kelly_constraints = [*constraints, *domain_constraints]

        if presolve is None:
            result = minimize(
                neg_kelly,
                w0,
                method="SLSQP",
                bounds=bounds,
                constraints=kelly_constraints,
                options={"ftol": 1e-12, "maxiter": 500},
            )
        else:
            result = presolve.minimize(neg_kelly, w0, constraints=domain_constraints)
    elif objective == "cvar":
        if returns_matrix is None:
            return None
        if returns_matrix.size == 0:
            return None

        cvar_weights = _minimize_empirical_cvar(
            returns_matrix,
            bounds,
            gross_range,
            groups,
            ticker_list,
            _borrow,
            cvar_alpha,
        )
        result = OptimizeResult(x=cvar_weights, success=cvar_weights is not None)
    elif (
        returns_matrix is not None
        and (
            positive_sortino := _maximize_positive_empirical_sortino(
                returns_matrix, bounds, gross_range, groups, ticker_list, _borrow
            )
        )
        is not None
    ):
        result = positive_sortino
    else:
        sortino_undefined = False

        def neg_sortino(w):
            nonlocal sortino_undefined
            borrow_monthly = max(_gross_weight(w) - 1.0, 0.0) * _borrow / 12.0
            if returns_matrix is not None:
                port_monthly = returns_matrix @ w
                mar_returns = port_monthly - borrow_monthly
                s = sortino_ratio(mar_returns, annualize=True)
                if s is None:
                    sortino_undefined = True
                    return 1e12
                return -s
            else:
                port_ret = w @ mean_ret
                borrow_cost = max(_gross_weight(w) - 1.0, 0.0) * _borrow
                downside_std = np.sqrt(w @ cov @ w)
                if downside_std < 1e-10:
                    return 0.0
                return -(port_ret - borrow_cost) / downside_std

        if returns_matrix is not None:
            initial_borrow = max(_gross_weight(w0) - 1.0, 0.0) * _borrow / 12.0
            if sortino_ratio(returns_matrix @ w0 - initial_borrow, annualize=True) is None:
                return None
        if presolve is None:
            result = minimize(
                neg_sortino,
                w0,
                method="SLSQP",
                bounds=bounds,
                constraints=constraints,
                options={"ftol": 1e-12, "maxiter": 500},
            )
        else:
            result = presolve.minimize(neg_sortino, w0)

        if sortino_undefined:
            return None

    if (
        result.success
        and (objective != "sharpe" or _net_excess_return(result.x, mean_ret, rf, borrow_rate) > 1e-10)
        and (objective != "kelly" or returns_matrix is None or bool(np.all(kelly_growth(result.x) > KELLY_MIN_GROWTH)))
        and _weights_are_feasible(
            result.x,
            bounds,
            groups,
            ticker_list,
            gross_range=leverage_range if leverage_range is not None else (1.0, 1.0),
            tolerance=2e-6,
        )
    ):
        return result.x
    return None


def _compute_frontier(
    mean_ret: np.ndarray,
    cov: np.ndarray,
    bounds: list[tuple[float, float]],
    n_points: int = 50,
    leverage_range: tuple[float, float] | None = None,
    borrow_rate: float = 0.0,
    groups: list[AssetGroup] | None = None,
    ticker_list: list[str] | None = None,
) -> list[dict]:
    from scipy.optimize import minimize

    n = len(mean_ret)

    if leverage_range is not None:
        lo, hi = leverage_range
        if hi - lo <= 1e-10:
            gross_target = (lo + hi) / 2.0
            constraints_base = [
                {"type": "eq", "fun": lambda w, target=gross_target: _gross_weight(w) - target},
            ]
            w0 = np.ones(n) / n * gross_target
        else:
            gross_target = None
            constraints_base = [
                {"type": "ineq", "fun": lambda w, _lo=lo: _gross_weight(w) - _lo},
                {"type": "ineq", "fun": lambda w, _hi=hi: _hi - _gross_weight(w)},
            ]
            w0 = np.ones(n) / n * (lo + hi) / 2
    else:
        gross_target = 1.0
        constraints_base = [{"type": "eq", "fun": lambda w: _gross_weight(w) - 1.0}]
        w0 = np.ones(n) / n
    redundant_exact_budget = _redundant_exact_budget_group(groups, ticker_list, gross_target)
    constraints_base = constraints_base + _group_constraints(
        groups,
        ticker_list,
        omit_exact_budget=redundant_exact_budget,
    )

    def port_var(w):
        return w @ cov @ w

    def net_return(w):
        return float(w @ mean_ret - max(_gross_weight(w) - 1.0, 0.0) * borrow_rate)

    gross_range = leverage_range if leverage_range is not None else (1.0, 1.0)
    presolve = _presolve_linear_constraints(
        *_cml_linear_problem(np.zeros(n), bounds, gross_range, 0.0, groups, ticker_list)
    )

    def serialize_point(raw_weights: np.ndarray) -> dict | None:
        serialized = np.asarray([float(value) for value in raw_weights], dtype=float)
        if not _weights_are_feasible(
            serialized,
            bounds,
            groups,
            ticker_list,
            gross_range=gross_range,
            tolerance=2e-6,
        ):
            return None
        risk = float(np.sqrt(serialized @ cov @ serialized))
        return {
            "return": round(net_return(serialized), 6),
            "risk": round(risk, 6),
            "weights": {str(i): float(serialized[i]) for i in range(n)},
        }

    if presolve is None:
        res_min = minimize(
            port_var,
            w0,
            method="SLSQP",
            bounds=bounds,
            constraints=constraints_base,
            options={"ftol": 1e-12, "maxiter": 500},
        )
    else:
        res_min = presolve.minimize(port_var, w0)
    if not res_min.success or not _weights_are_feasible(
        res_min.x,
        bounds,
        groups,
        ticker_list,
        gross_range=gross_range,
        tolerance=2e-6,
    ):
        return []

    if presolve is None:
        res_max = minimize(
            lambda w: -net_return(w),
            w0,
            method="SLSQP",
            bounds=bounds,
            constraints=constraints_base,
            options={"ftol": 1e-12, "maxiter": 500},
        )
    else:
        res_max = presolve.minimize(lambda w: -net_return(w), w0)
    if not res_max.success or not _weights_are_feasible(
        res_max.x,
        bounds,
        groups,
        ticker_list,
        gross_range=gross_range,
        tolerance=2e-6,
    ):
        return []

    min_ret = net_return(res_min.x)
    max_ret = net_return(res_max.x)

    if max_ret - min_ret <= 1e-10:
        point = serialize_point(res_min.x)
        return [point] if point is not None else []

    targets = np.linspace(min_ret, max_ret, n_points)
    frontier = []

    for point_index, target in enumerate(targets):
        if leverage_range is not None:
            _lo, _hi = leverage_range
            if gross_target is not None:
                cons = [
                    {"type": "eq", "fun": lambda w, fixed=gross_target: _gross_weight(w) - fixed},
                    {
                        "type": "eq",
                        "fun": lambda w, t=target: w @ mean_ret - max(_gross_weight(w) - 1.0, 0.0) * borrow_rate - t,
                    },
                ]
            else:
                cons = [
                    {"type": "ineq", "fun": lambda w, __lo=_lo: _gross_weight(w) - __lo},
                    {"type": "ineq", "fun": lambda w, __hi=_hi: __hi - _gross_weight(w)},
                    {
                        "type": "eq",
                        "fun": lambda w, t=target: w @ mean_ret - max(_gross_weight(w) - 1.0, 0.0) * borrow_rate - t,
                    },
                ]
        else:
            cons = [
                {"type": "eq", "fun": lambda w: _gross_weight(w) - 1.0},
                {"type": "eq", "fun": lambda w, t=target: w @ mean_ret - t},
            ]
        cons = cons + _group_constraints(
            groups,
            ticker_list,
            omit_exact_budget=redundant_exact_budget,
        )
        alpha = point_index / max(n_points - 1, 1)
        target_seed = (1.0 - alpha) * res_min.x + alpha * res_max.x
        if presolve is None:
            res = minimize(
                port_var,
                target_seed,
                method="SLSQP",
                bounds=bounds,
                constraints=cons,
                options={"ftol": 1e-12, "maxiter": 500},
            )
        else:
            res = presolve.minimize(
                port_var,
                target_seed,
                constraints=[{"type": "eq", "fun": lambda w, t=target: net_return(w) - t}],
            )
        if res.success and _weights_are_feasible(
            res.x,
            bounds,
            groups,
            ticker_list,
            gross_range=gross_range,
            tolerance=2e-6,
        ):
            point = serialize_point(res.x)
            if point is not None:
                frontier.append(point)

    return frontier


def _cml_feasible_gross_domain(
    bounds: list[tuple[float, float]],
    max_leverage: float,
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
) -> tuple[float, float] | None:
    from scipy.optimize import linprog

    n_assets = len(bounds)
    if n_assets == 0 or max_leverage < 0.0:
        return None

    objective = np.ones(n_assets, dtype=float)
    upper_rows = [objective]
    upper_targets = [float(max_leverage)]
    equality_rows: list[np.ndarray] = []
    equality_targets: list[float] = []

    if groups:
        if ticker_list is None:
            raise ValueError("ticker_list is required when groups are configured")
        for group, indices in _group_indices(groups, ticker_list):
            row = np.zeros(n_assets, dtype=float)
            row[indices] = 1.0
            if group.min_weight > 0.0:
                upper_rows.append(-row)
                upper_targets.append(-float(group.min_weight))
            if group.max_weight != 1.0:
                upper_rows.append(row)
                upper_targets.append(float(group.max_weight))
            if group.budget > 0.0:
                equality_rows.append(row)
                equality_targets.append(float(group.budget))

    lp_bounds = [(max(float(lower), 0.0), float(upper)) for lower, upper in bounds]
    common = {
        "A_ub": np.asarray(upper_rows),
        "b_ub": np.asarray(upper_targets),
        "A_eq": np.asarray(equality_rows) if equality_rows else None,
        "b_eq": np.asarray(equality_targets) if equality_targets else None,
        "bounds": lp_bounds,
        "method": "highs",
    }
    minimum = linprog(objective, **common)
    maximum = linprog(-objective, **common)
    if not minimum.success or not maximum.success:
        return None
    if not _weights_are_feasible(
        minimum.x,
        bounds,
        groups,
        ticker_list,
        gross_range=(0.0, max_leverage),
        tolerance=2e-7,
    ) or not _weights_are_feasible(
        maximum.x,
        bounds,
        groups,
        ticker_list,
        gross_range=(0.0, max_leverage),
        tolerance=2e-7,
    ):
        return None
    return _gross_weight(minimum.x), _gross_weight(maximum.x)


def _financed_total_return(
    weights: np.ndarray,
    mean_ret: np.ndarray,
    risk_free_rate: float,
    borrow_rate: float,
) -> float:
    return risk_free_rate + _net_excess_return(weights, mean_ret, risk_free_rate, borrow_rate)


def _cml_financing_regimes(
    gross_domain: tuple[float, float],
    risk_free_rate: float,
    borrow_rate: float,
) -> list[tuple[tuple[float, float], float]]:
    gross_min, gross_max = gross_domain
    if abs(borrow_rate - risk_free_rate) <= 1e-12:
        return [((gross_min, gross_max), risk_free_rate)]

    regimes: list[tuple[tuple[float, float], float]] = []
    lending_max = min(gross_max, 1.0)
    if gross_min <= lending_max + 2e-7:
        regimes.append(((gross_min, lending_max), risk_free_rate))
    borrowing_min = max(gross_min, 1.0)
    if borrowing_min <= gross_max + 2e-7:
        regimes.append(((borrowing_min, gross_max), borrow_rate))
    return regimes


def _cml_linear_problem(
    mean_ret: np.ndarray,
    bounds: list[tuple[float, float]],
    gross_range: tuple[float, float],
    financing_rate: float,
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    target_return: float | None = None,
) -> tuple[np.ndarray | None, np.ndarray | None, np.ndarray | None, np.ndarray | None, list[tuple[float, float]]]:
    n_assets = len(mean_ret)
    gross_min, gross_max = gross_range
    equality_rows: list[np.ndarray] = []
    equality_targets: list[float] = []
    upper_rows: list[np.ndarray] = []
    upper_targets: list[float] = []
    gross_row = np.ones(n_assets, dtype=float)
    collapsed_gross = gross_max - gross_min <= 1e-10
    gross_target = (gross_min + gross_max) / 2.0 if collapsed_gross else None
    redundant_budget = _redundant_exact_budget_group(groups, ticker_list, gross_target)

    if gross_target is not None:
        equality_rows.append(gross_row)
        equality_targets.append(gross_target)
    else:
        upper_rows.extend((-gross_row, gross_row))
        upper_targets.extend((-gross_min, gross_max))

    if groups:
        if ticker_list is None:
            raise ValueError("ticker_list is required when groups are configured")
        for group, indices in _group_indices(groups, ticker_list):
            row = np.zeros(n_assets, dtype=float)
            row[indices] = 1.0
            if group.min_weight > 0.0:
                upper_rows.append(-row)
                upper_targets.append(-float(group.min_weight))
            if group.max_weight != 1.0:
                upper_rows.append(row)
                upper_targets.append(float(group.max_weight))
            if group.budget > 0.0 and group is not redundant_budget:
                equality_rows.append(row)
                equality_targets.append(float(group.budget))

    if target_return is not None:
        upper_rows.append(-(mean_ret - financing_rate))
        upper_targets.append(financing_rate - target_return)

    return (
        np.asarray(upper_rows) if upper_rows else None,
        np.asarray(upper_targets) if upper_targets else None,
        np.asarray(equality_rows) if equality_rows else None,
        np.asarray(equality_targets) if equality_targets else None,
        [(max(float(lower), 0.0), float(upper)) for lower, upper in bounds],
    )


def _solve_cml_regime_min_variance(
    mean_ret: np.ndarray,
    cov: np.ndarray,
    bounds: list[tuple[float, float]],
    gross_range: tuple[float, float],
    financing_rate: float,
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
    target_return: float | None = None,
) -> np.ndarray | None:
    from scipy.optimize import Bounds, LinearConstraint, linprog, minimize

    A_ub, b_ub, A_eq, b_eq, lp_bounds = _cml_linear_problem(
        mean_ret,
        bounds,
        gross_range,
        financing_rate,
        groups,
        ticker_list,
        target_return,
    )
    feasible = linprog(
        np.zeros(len(mean_ret), dtype=float),
        A_ub=A_ub,
        b_ub=b_ub,
        A_eq=A_eq,
        b_eq=b_eq,
        bounds=lp_bounds,
        method="highs",
    )
    if not feasible.success:
        return None

    linear_constraints = []
    if A_eq is not None and b_eq is not None:
        linear_constraints.append(LinearConstraint(A_eq, b_eq, b_eq))
    if A_ub is not None and b_ub is not None:
        linear_constraints.append(LinearConstraint(A_ub, np.full(len(b_ub), -np.inf), b_ub))
    symmetric_cov = (cov + cov.T) / 2.0

    def variance(weights: np.ndarray) -> float:
        return float(weights @ symmetric_cov @ weights)

    def variance_gradient(weights: np.ndarray) -> np.ndarray:
        return 2.0 * symmetric_cov @ weights

    lower_bounds = np.asarray([item[0] for item in lp_bounds], dtype=float)
    upper_bounds = np.asarray([item[1] for item in lp_bounds], dtype=float)
    presolve = _presolve_linear_constraints(A_ub, b_ub, A_eq, b_eq, lp_bounds)
    if presolve is None:
        result = minimize(
            variance,
            feasible.x,
            jac=variance_gradient,
            method="SLSQP",
            bounds=Bounds(lower_bounds, upper_bounds),
            constraints=linear_constraints,
            options={"ftol": 1e-12, "maxiter": 500},
        )
    else:
        result = presolve.minimize(variance, feasible.x, jac=variance_gradient)
    if not result.success or not _weights_are_feasible(
        result.x,
        bounds,
        groups,
        ticker_list,
        gross_range=gross_range,
        tolerance=2e-6,
    ):
        return None
    regime_return = float(financing_rate + result.x @ (mean_ret - financing_rate))
    if target_return is not None and regime_return < target_return - 2e-7:
        return None
    return np.asarray(result.x, dtype=float)


def _solve_cml_regime_max_return(
    mean_ret: np.ndarray,
    bounds: list[tuple[float, float]],
    gross_range: tuple[float, float],
    financing_rate: float,
    groups: list[AssetGroup] | None,
    ticker_list: list[str] | None,
) -> float | None:
    from scipy.optimize import linprog

    A_ub, b_ub, A_eq, b_eq, lp_bounds = _cml_linear_problem(
        mean_ret,
        bounds,
        gross_range,
        financing_rate,
        groups,
        ticker_list,
    )
    result = linprog(
        -(mean_ret - financing_rate),
        A_ub=A_ub,
        b_ub=b_ub,
        A_eq=A_eq,
        b_eq=b_eq,
        bounds=lp_bounds,
        method="highs",
    )
    if not result.success:
        return None
    return float(financing_rate + result.x @ (mean_ret - financing_rate))


class CMLUnavailableError(ValueError):
    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def _compute_cml(
    mean_ret: np.ndarray,
    cov: np.ndarray,
    bounds: list[tuple[float, float]],
    rf: float,
    max_leverage: float,
    borrow_rate: float,
    n_points: int = 30,
    groups: list[AssetGroup] | None = None,
    ticker_list: list[str] | None = None,
) -> dict:
    if n_points <= 0:
        raise CMLUnavailableError("invalid_point_count", "CML requires at least one serialized point")

    gross_domain = _cml_feasible_gross_domain(bounds, max_leverage, groups, ticker_list)
    if gross_domain is None:
        raise CMLUnavailableError(
            "infeasible_constraints", "CML constraints are infeasible over the permitted gross-exposure domain"
        )
    if gross_domain[1] < 1.0 - 2e-7:
        raise CMLUnavailableError(
            "unsupported_gross_domain", "CML constraints do not admit gross exposure at or above 1"
        )

    regimes = _cml_financing_regimes(gross_domain, rf, borrow_rate)
    if not regimes:
        raise CMLUnavailableError(
            "unsupported_financing_regime", "CML constraints do not admit a supported financing regime"
        )

    def global_minimum_variance(target_return: float | None = None) -> np.ndarray | None:
        solutions: list[tuple[np.ndarray, float, float]] = []
        for gross_range, financing_rate in regimes:
            weights = _solve_cml_regime_min_variance(
                mean_ret,
                cov,
                bounds,
                gross_range,
                financing_rate,
                groups,
                ticker_list,
                target_return,
            )
            if weights is None:
                continue
            risk = float(np.sqrt(weights @ cov @ weights))
            total_return = _financed_total_return(weights, mean_ret, rf, borrow_rate)
            solutions.append((weights, risk, total_return))
        if not solutions:
            return None
        solutions.sort(key=lambda item: (item[1], -item[2]))
        return solutions[0][0]

    gross_one_feasible = gross_domain[0] - 2e-7 <= 1.0 <= gross_domain[1] + 2e-7
    structural_tangencies: list[np.ndarray] = []
    cash_tangencies: list[tuple[np.ndarray, float]] = []
    for gross_range, financing_rate in regimes:
        weights = _optimize_positive_sharpe_regime(
            mean_ret,
            cov,
            rf,
            bounds,
            groups,
            ticker_list,
            gross_range,
            financing_rate,
        )
        if weights is None:
            continue
        risk = float(np.sqrt(weights @ cov @ weights))
        if risk <= 1e-10:
            continue
        sharpe = _net_excess_return(weights, mean_ret, rf, borrow_rate) / risk
        if sharpe > 1e-10:
            cash_tangencies.append((weights, sharpe))

    if gross_one_feasible:
        lending_tangency = _optimize_positive_sharpe_regime(
            mean_ret,
            cov,
            rf,
            bounds,
            groups,
            ticker_list,
            (1.0, 1.0),
            rf,
        )
        borrowing_tangency = _optimize_positive_sharpe_regime(
            mean_ret,
            cov,
            borrow_rate,
            bounds,
            groups,
            ticker_list,
            (1.0, 1.0),
            borrow_rate,
        )
        for weights in (lending_tangency, borrowing_tangency):
            if weights is not None:
                structural_tangencies.append(weights)
        if lending_tangency is not None:
            risk = float(np.sqrt(lending_tangency @ cov @ lending_tangency))
            if risk > 1e-10:
                sharpe = _net_excess_return(lending_tangency, mean_ret, rf, borrow_rate) / risk
                if sharpe > 1e-10:
                    cash_tangencies.append((lending_tangency, sharpe))

    if not cash_tangencies:
        raise CMLUnavailableError(
            "no_positive_net_excess_return",
            "CML tangency is undefined over the feasible gross-exposure domain",
        )
    best_sharpe = max(item[1] for item in cash_tangencies)
    best_tangencies = [item[0] for item in cash_tangencies if item[1] >= best_sharpe - 1e-9]
    tang_w = min(best_tangencies, key=lambda weights: abs(_gross_weight(weights) - 1.0))
    tang_target = _financed_total_return(tang_w, mean_ret, rf, borrow_rate)
    canonical_tangency = global_minimum_variance(tang_target)
    if canonical_tangency is not None:
        canonical_risk = float(np.sqrt(canonical_tangency @ cov @ canonical_tangency))
        if canonical_risk > 1e-10:
            canonical_sharpe = _net_excess_return(canonical_tangency, mean_ret, rf, borrow_rate) / canonical_risk
            if canonical_sharpe >= best_sharpe - 1e-8:
                tang_w = canonical_tangency

    tang_leverage = _gross_weight(tang_w)
    if tang_leverage < 1e-10:
        raise CMLUnavailableError("zero_risky_exposure", "CML tangency is undefined at zero risky exposure")
    tang_ret = _financed_total_return(tang_w, mean_ret, rf, borrow_rate)
    tang_vol = float(np.sqrt(tang_w @ cov @ tang_w))
    if tang_vol < 1e-10:
        raise CMLUnavailableError("zero_volatility", "CML tangency is undefined at zero volatility")
    tang_sharpe = (tang_ret - rf) / tang_vol
    if tang_sharpe <= 1e-10:
        raise CMLUnavailableError(
            "no_positive_net_excess_return",
            "CML tangency is undefined without positive net excess return",
        )

    candidate_weights: list[np.ndarray] = []
    mandatory_weight_keys: set[tuple[float, ...]] = set()

    def add_weights(weights: np.ndarray, *, mandatory: bool = False) -> None:
        vector = np.asarray(weights, dtype=float)
        if not _weights_are_feasible(
            vector,
            bounds,
            groups,
            ticker_list,
            gross_range=(0.0, max_leverage),
            tolerance=2e-6,
        ):
            raise ValueError("Capital-allocation envelope produced weights outside the final constraints")
        leverage = _gross_weight(vector)
        if leverage > 1e-10 and _net_excess_return(vector, mean_ret, rf, borrow_rate) <= 1e-10:
            return
        candidate_weights.append(vector)
        if mandatory:
            mandatory_weight_keys.add(tuple(np.round(vector, 12)))

    if gross_domain[1] - gross_domain[0] <= 2e-7:
        add_weights(tang_w, mandatory=True)
    else:
        minimum_variance = global_minimum_variance()
        if minimum_variance is None:
            raise CMLUnavailableError(
                "minimum_variance_unavailable", "CML minimum-variance endpoint could not be solved"
            )
        minimum_return = _financed_total_return(minimum_variance, mean_ret, rf, borrow_rate)
        regime_maxima = [
            maximum
            for gross_range, financing_rate in regimes
            if (
                maximum := _solve_cml_regime_max_return(
                    mean_ret,
                    bounds,
                    gross_range,
                    financing_rate,
                    groups,
                    ticker_list,
                )
            )
            is not None
        ]
        if not regime_maxima:
            raise CMLUnavailableError("maximum_return_unavailable", "CML maximum-return endpoint could not be solved")
        maximum_return = max(regime_maxima)
        dense_count = max(n_points * 3, 60)
        if maximum_return - minimum_return <= 1e-10:
            targets = np.array([minimum_return])
        else:
            targets = np.linspace(minimum_return, maximum_return, dense_count)

        mandatory_targets = [minimum_return, maximum_return, tang_ret]
        mandatory_targets.extend(
            _financed_total_return(weights, mean_ret, rf, borrow_rate) for weights in structural_tangencies
        )
        mandatory_targets.extend(regime_maxima)
        if gross_one_feasible:
            gross_one_maximum = _solve_cml_regime_max_return(
                mean_ret,
                bounds,
                (1.0, 1.0),
                rf,
                groups,
                ticker_list,
            )
            if gross_one_maximum is not None:
                mandatory_targets.append(gross_one_maximum)
        targets = np.unique(np.concatenate((targets, np.asarray(mandatory_targets, dtype=float))))

        for target in targets:
            weights = global_minimum_variance(float(target))
            if weights is None:
                continue
            mandatory = any(abs(float(target) - value) <= 1e-10 for value in mandatory_targets)
            add_weights(weights, mandatory=mandatory)
        add_weights(tang_w, mandatory=True)

    if not candidate_weights:
        raise CMLUnavailableError(
            "no_positive_net_excess_return",
            "CML has no positive-excess point satisfying the authoritative final constraints",
        )

    unique: dict[tuple[float, ...], tuple[np.ndarray, float, float]] = {}
    for weights in candidate_weights:
        total_return = _financed_total_return(weights, mean_ret, rf, borrow_rate)
        risk = float(np.sqrt(weights @ cov @ weights))
        key = tuple(np.round(weights, 12))
        unique[key] = (weights, total_return, risk)

    ordered = sorted(unique.values(), key=lambda item: (item[2], -item[1]))
    efficient: list[tuple[np.ndarray, float, float]] = []
    best_return = -np.inf
    for item in ordered:
        if item[1] > best_return + 1e-10:
            efficient.append(item)
            best_return = item[1]

    if len(efficient) > n_points:
        tangency_index = min(
            range(len(efficient)),
            key=lambda index: float(np.linalg.norm(efficient[index][0] - tang_w)),
        )
        priority = [tangency_index]
        for key in mandatory_weight_keys:
            for index, item in enumerate(efficient):
                if tuple(np.round(item[0], 12)) == key:
                    priority.append(index)
                    break
        priority.extend((0, len(efficient) - 1))
        mandatory: set[int] = set()
        for index in priority:
            if len(mandatory) >= n_points:
                break
            mandatory.add(index)
        remaining = [index for index in range(len(efficient)) if index not in mandatory]
        slots = max(n_points - len(mandatory), 0)
        if slots:
            selected_positions = np.linspace(0, len(remaining) - 1, slots, dtype=int)
            mandatory.update(remaining[int(position)] for position in selected_positions)
        efficient = [item for index, item in enumerate(efficient) if index in mandatory]

    cml_points = []
    for weights, total_return, risk in efficient:
        leverage = _gross_weight(weights)
        cml_points.append(
            {
                "return": round(total_return, 6),
                "risk": round(risk, 6),
                "leverage": float(leverage),
                "weights": {str(i): float(weight) for i, weight in enumerate(weights)},
            }
        )

    return {
        "tangency": {
            "return": round(tang_ret, 6),
            "risk": round(tang_vol, 6),
            "sharpe": round(tang_sharpe, 4),
            "leverage": float(tang_leverage),
            "weights": {str(i): float(weight) for i, weight in enumerate(tang_w)},
        },
        "cml_points": cml_points,
    }


def _leverage_line_search(
    returns: np.ndarray,
    weights: np.ndarray,
    max_leverage: float,
    borrow_rate: float,
    risk_free_rate: float,
    criterion: str = "sharpe",
    n_points: int = 50,
    bounds: list[tuple[float, float]] | None = None,
    groups: list[AssetGroup] | None = None,
    ticker_list: list[str] | None = None,
) -> float | None:
    port_monthly = returns @ weights
    rf_monthly = risk_free_rate / 12.0
    best_L, best_score = 1.0, -np.inf
    found = False

    for L in np.linspace(1.0, max_leverage, n_points):
        if not _weights_are_feasible(
            weights * L,
            bounds,
            groups,
            ticker_list,
            gross_range=(1.0, max_leverage),
        ):
            continue
        borrow_monthly = borrow_rate / 12.0 * (L - 1.0)
        net_monthly = port_monthly * L - borrow_monthly
        excess = net_monthly - rf_monthly

        if criterion == "sortino":
            score = sortino_ratio(net_monthly, annualize=True)
            if score is None:
                return None
        else:
            std_ex = float(np.std(excess, ddof=1))
            score = float(np.mean(excess) / std_ex * np.sqrt(12)) if std_ex > 1e-10 else -np.inf

        if score > best_score:
            best_score, best_L = score, L
            found = True

    return best_L if found else None


def _cluster_var(cov_sub: np.ndarray) -> float:
    diag = np.diag(cov_sub)
    diag = np.where(diag > 0, diag, 1e-10)
    ivp = 1.0 / diag
    ivp = ivp / ivp.sum()
    return float(ivp @ cov_sub @ ivp)


def _cluster_expected_return(exp_ret_sub: np.ndarray, cov_sub: np.ndarray) -> float:
    diag = np.diag(cov_sub)
    diag = np.where(diag > 0, diag, 1e-10)
    ivp = 1.0 / diag
    ivp = ivp / ivp.sum()
    return float(ivp @ exp_ret_sub)


def _shrink_returns(returns: np.ndarray) -> np.ndarray:
    """Jorion (1986), "Bayes-Stein Estimation for Portfolio Analysis"."""
    T, N = returns.shape
    if T <= N + 2:
        raise ValueError(f"Jorion Bayes-Stein scaling requires T > N + 2; received T={T}, N={N}")
    mu_hat_monthly = np.mean(returns, axis=0)
    sample_cov_monthly = _validate_covariance(
        _annual_cov(returns) / 12.0,
        context="Bayes-Stein covariance",
    )
    Sigma_monthly = sample_cov_monthly * (T - 1) / (T - N - 2)
    ones = np.ones(N, dtype=float)
    sigma_inv_mu = np.linalg.solve(Sigma_monthly, mu_hat_monthly)
    sigma_inv_one = np.linalg.solve(Sigma_monthly, ones)
    mu_0_monthly = float((ones @ sigma_inv_mu) / (ones @ sigma_inv_one))

    delta = mu_hat_monthly - mu_0_monthly
    denom = float(delta @ np.linalg.solve(Sigma_monthly, delta))
    lam = (N + 2) / ((N + 2) + T * denom) if denom > 0 else 1.0

    lam = np.clip(lam, 0, 1)
    shrunk_monthly = (1 - lam) * mu_hat_monthly + lam * mu_0_monthly
    return shrunk_monthly * 12.0


def _hrp_weights(
    cov: np.ndarray,
    expected_returns: np.ndarray | None = None,
    kappa: float = 0.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Lopez de Prado (2016), "Building Diversified Portfolios that Outperform Out of Sample", pp. 60-61 and Appendix."""
    cov = _validate_covariance(cov, context="HRP covariance")
    n = cov.shape[0]
    if n == 1:
        return np.array([1.0]), np.array([0])

    std = np.sqrt(np.diag(cov))
    _, dist = _corr_distance(cov / np.outer(std, std), n)
    link = linkage(pdist(dist, metric="euclidean"), method="single")

    sort_ix = leaves_list(link).astype(int)

    weights = np.ones(n)
    cluster_items = [sort_ix.tolist()]

    while cluster_items:
        next_level = []
        for items in cluster_items:
            if len(items) <= 1:
                continue
            mid = len(items) // 2
            left = items[:mid]
            right = items[mid:]

            var_left = _cluster_var(cov[np.ix_(left, left)])
            var_right = _cluster_var(cov[np.ix_(right, right)])

            if kappa > 0 and expected_returns is not None:
                ret_left = _cluster_expected_return(expected_returns[left], cov[np.ix_(left, left)])
                ret_right = _cluster_expected_return(expected_returns[right], cov[np.ix_(right, right)])

                inv_var_left = 1.0 / max(var_left, 1e-10)
                inv_var_right = 1.0 / max(var_right, 1e-10)

                eps = 0.005
                tilt_left = max(ret_left, eps) ** kappa
                tilt_right = max(ret_right, eps) ** kappa

                score_left = inv_var_left * tilt_left
                score_right = inv_var_right * tilt_right
                alloc_left = score_left / (score_left + score_right)
            else:
                total_var = var_left + var_right
                alloc_left = 1.0 - var_left / total_var if total_var > 0 else 0.5

            for i in left:
                weights[i] *= alloc_left
            for i in right:
                weights[i] *= 1.0 - alloc_left

            if len(left) > 1:
                next_level.append(left)
            if len(right) > 1:
                next_level.append(right)
        cluster_items = next_level

    weights = weights / weights.sum()
    return weights, sort_ix


def _hrp_weights_grouped(
    cov: np.ndarray,
    tickers: list[str],
    groups: list[AssetGroup],
    expected_returns: np.ndarray | None = None,
    kappa: float = 0.0,
    return_order: bool = False,
    target_gross: float = 1.0,
) -> np.ndarray | tuple[np.ndarray, np.ndarray]:
    cov = _validate_covariance(cov, context="grouped HRP covariance")
    n = len(tickers)
    ticker_to_idx = {t: i for i, t in enumerate(tickers)}
    weights = np.zeros(n)

    if any(group.min_weight > 0 or group.max_weight != 1.0 for group in groups):
        raise ValueError("Grouped HRP does not support min/max group constraints; use exact budgets or MVO")
    resolved = _group_indices(groups, tickers)

    grouped_tickers = {tickers[int(i)] for _group, indices in resolved for i in indices}

    ungrouped = [t for t in tickers if t not in grouped_tickers]
    effective_groups = [group for group, _indices in resolved]
    if ungrouped:
        effective_groups.append(AssetGroup(name="Other", tickers=ungrouped, budget=0))

    if len(effective_groups) == 0:
        w, order = _hrp_weights(cov, expected_returns=expected_returns, kappa=kappa)
        return (w, order) if return_order else w

    group_indices = []
    for g in effective_groups:
        indices = [ticker_to_idx[t] for t in g.tickers if t in ticker_to_idx]
        group_indices.append(indices)

    n_groups = len(effective_groups)
    group_cov = np.zeros((n_groups, n_groups))
    for i, gi in enumerate(group_indices):
        for j, gj in enumerate(group_indices):
            wi = np.ones(len(gi)) / len(gi)
            wj = np.ones(len(gj)) / len(gj)
            group_cov[i, j] = wi @ cov[np.ix_(gi, gj)] @ wj
    group_exp_ret = None
    if kappa > 0 and expected_returns is not None:
        group_exp_ret = np.array([np.mean(expected_returns[gi]) for gi in group_indices])

    if n_groups == 1:
        group_order = np.array([0], dtype=int)
    else:
        _, group_order = _hrp_weights(group_cov, expected_returns=group_exp_ret, kappa=kappa)

    explicit_total = float(sum(group.budget for group in effective_groups if group.budget > 0))
    if explicit_total > target_gross + 1e-10:
        raise ValueError("Grouped HRP exact budgets exceed target gross exposure")
    auto_indices = [i for i, group in enumerate(effective_groups) if group.budget == 0]
    group_weights = np.array([group.budget if group.budget > 0 else 0.0 for group in effective_groups], dtype=float)
    remainder = max(target_gross - explicit_total, 0.0)
    if auto_indices:
        if len(auto_indices) == 1:
            auto_weights = np.array([1.0])
        else:
            auto_cov = group_cov[np.ix_(auto_indices, auto_indices)]
            auto_exp_ret = group_exp_ret[auto_indices] if group_exp_ret is not None else None
            auto_weights, _ = _hrp_weights(auto_cov, expected_returns=auto_exp_ret, kappa=kappa)
        group_weights[auto_indices] = remainder * auto_weights
    elif abs(explicit_total - target_gross) > 1e-10:
        raise ValueError("Grouped HRP exact budgets leave an unassigned remainder but no auto-budget group")

    intra_orders: dict[int, list[int]] = {}
    for gi_idx, (_g, g_idx_list) in enumerate(zip(effective_groups, group_indices)):
        if len(g_idx_list) == 0:
            continue
        if len(g_idx_list) == 1:
            weights[g_idx_list[0]] = group_weights[gi_idx]
            intra_orders[gi_idx] = [g_idx_list[0]]
        else:
            sub_cov = cov[np.ix_(g_idx_list, g_idx_list)]
            sub_exp_ret = expected_returns[g_idx_list] if (kappa > 0 and expected_returns is not None) else None
            sub_w, sub_order = _hrp_weights(sub_cov, expected_returns=sub_exp_ret, kappa=kappa)
            for j, idx in enumerate(g_idx_list):
                weights[idx] = sub_w[j] * group_weights[gi_idx]
            intra_orders[gi_idx] = [g_idx_list[int(j)] for j in sub_order]

    total = weights.sum()
    if not np.isclose(total, target_gross, rtol=0.0, atol=1e-10):
        raise ValueError(f"Grouped HRP produced invalid total weight {total:.12g}")
    displayed_order = np.array(
        [asset_idx for group_idx in group_order for asset_idx in intra_orders[int(group_idx)]],
        dtype=int,
    )
    return (weights, displayed_order) if return_order else weights


def _grouped_hrp_leverage_search(
    returns: np.ndarray,
    cov: np.ndarray,
    tickers: list[str],
    groups: list[AssetGroup],
    max_leverage: float,
    borrow_rate: float,
    risk_free_rate: float,
    bounds: list[tuple[float, float]],
    *,
    expected_returns: np.ndarray | None = None,
    kappa: float = 0.0,
    n_points: int = 50,
) -> tuple[np.ndarray, np.ndarray] | None:
    resolved = _group_indices(groups, tickers)
    grouped = {int(index) for _group, indices in resolved for index in indices}
    explicit_total = float(sum(group.budget for group, _indices in resolved if group.budget > 0))
    has_auto_remainder = any(group.budget == 0 for group, _indices in resolved) or len(grouped) < len(tickers)
    if explicit_total > max_leverage + 1e-10:
        return None
    if not has_auto_remainder and explicit_total < 1.0 - 1e-10:
        return None

    min_gross = max(1.0, explicit_total)
    max_gross = max_leverage if has_auto_remainder else explicit_total
    if min_gross > max_gross + 1e-10:
        return None

    min_weights, order = _hrp_weights_grouped(
        cov,
        tickers,
        groups,
        expected_returns=expected_returns,
        kappa=kappa,
        return_order=True,
        target_gross=min_gross,
    )
    if max_gross > min_gross + 1e-12:
        max_weights = _hrp_weights_grouped(
            cov,
            tickers,
            groups,
            expected_returns=expected_returns,
            kappa=kappa,
            target_gross=max_gross,
        )
    else:
        max_weights = min_weights

    best_weights: np.ndarray | None = None
    best_score = -np.inf
    for gross in np.linspace(min_gross, max_gross, n_points):
        alpha = 0.0 if max_gross <= min_gross else (gross - min_gross) / (max_gross - min_gross)
        weights = (1.0 - alpha) * min_weights + alpha * max_weights
        if not _weights_are_feasible(
            weights,
            bounds,
            groups,
            tickers,
            gross_range=(1.0, max_leverage),
            tolerance=2e-6,
        ):
            continue
        borrow_monthly = max(_gross_weight(weights) - 1.0, 0.0) * borrow_rate / 12.0
        excess = returns @ weights - borrow_monthly - risk_free_rate / 12.0
        volatility = float(np.std(excess, ddof=1))
        if volatility <= 1e-10:
            continue
        score = float(np.mean(excess) / volatility * np.sqrt(12))
        if score > best_score:
            best_score = score
            best_weights = weights

    return (best_weights, order) if best_weights is not None else None


def _forward_projection(
    returns: np.ndarray,
    cpi_monthly: np.ndarray,
    weights: np.ndarray,
    initial_amount: float,
    projection_years: int,
    n_simulations: int,
    block_min: int,
    block_max: int,
    rebalance: str,
    borrow_rate: float = 0.0,
    maintenance_margin: float = 0.25,
    intra_month_proxy: bool = False,
    intra_month_multiplier: float = 1.5,
    margin_call_action: str = "deleverage",
    rebalance_spread_pct: float = 0.0,
    transaction_cost_fixed: float = 0.0,
    rebalance_threshold: float = 0.10,
    rate_stress: bool = False,
    seed: int | None = None,
) -> dict:
    """Threshold rebalancing: Daryanani (2008), "Opportunistic Rebalancing"."""
    H = len(returns)
    total_months = projection_years * 12
    rng = np.random.default_rng(seed)
    w_gross = _gross_weight(weights)
    if np.any(weights < -1e-12):
        raise ValueError("Strategy forward projection does not support short positions; use long-only weights")
    if w_gross < 1.0 - 1e-6:
        raise ValueError(f"gross exposure must be at least 1.0, got {w_gross:.8f}")
    if w_gross > 1.0 + 1e-6 and borrow_rate <= 0:
        raise ValueError("gross exposure above 1.0 requires a positive borrow_rate")

    idx_matrix = generate_bootstrap_index_matrix(
        n_simulations,
        total_months,
        H,
        block_min,
        block_max,
        rng,
    )

    paths = _simulate_paths(
        returns,
        cpi_monthly,
        idx_matrix,
        weights,
        initial_amount,
        rebalance,
        "none",
        0.0,
        False,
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
    wealth_all = paths.wealth
    ruin_mask = np.any(wealth_all[:, 1:] < 1.0, axis=1)
    margin_call_count = paths.margin_call_count
    total_liquidated = paths.total_liquidated
    leverage_history = paths.month_end_leverage
    transaction_spread_total = paths.spread_costs
    transaction_fixed_total = paths.fixed_costs
    transaction_cost_total = transaction_spread_total + transaction_fixed_total
    transaction_order_total = sum(paths.event_orders.values())

    cpi_bootstrapped = cpi_monthly[idx_matrix]
    cum_cpi = np.cumprod(1.0 + cpi_bootstrapped, axis=1)
    cum_cpi_full = np.ones((n_simulations, total_months + 1))
    cum_cpi_full[:, 1:] = cum_cpi
    wealth_real = wealth_all / cum_cpi_full

    percentiles = {}
    for p in [5, 10, 25, 50, 75, 90, 95]:
        pvals = np.percentile(wealth_real, p, axis=0)
        percentiles[f"p{p}"] = [round(float(v), 2) for v in pvals]

    sample_path_months = list(range(0, total_months + 1, 5))
    if not sample_path_months or sample_path_months[-1] != total_months:
        sample_path_months.append(total_months)
    sample_indices = rng.choice(n_simulations, size=min(15, n_simulations), replace=False)
    sample_paths = []
    for idx in sample_indices:
        path = wealth_real[idx]
        downsampled = [round(float(path[month]), 2) for month in sample_path_months]
        sample_paths.append(downsampled)

    result = {
        "percentiles": percentiles,
        "sample_paths": sample_paths,
        "sample_path_months": sample_path_months,
        "n_simulations": n_simulations,
        "projection_months": total_months,
        "ruin_rate": round(float(np.mean(ruin_mask)), 4),
        "transaction_cost_summary": {
            "mean": round(float(np.mean(transaction_cost_total)), 2),
            "p10": round(float(np.percentile(transaction_cost_total, 10)), 2),
            "p50": round(float(np.percentile(transaction_cost_total, 50)), 2),
            "p90": round(float(np.percentile(transaction_cost_total, 90)), 2),
            "mean_spread": round(float(np.mean(transaction_spread_total)), 2),
            "mean_fixed": round(float(np.mean(transaction_fixed_total)), 2),
            "mean_order_count": round(float(np.mean(transaction_order_total)), 2),
        },
    }

    if is_leveraged:
        lev_pcts = {}
        for p in [10, 50, 90]:
            pvals = np.percentile(leverage_history, p, axis=0)
            lev_pcts[f"p{p}"] = [round(float(v), 4) for v in pvals]
        lev_mean = np.mean(leverage_history, axis=0)
        lev_pcts["mean"] = [round(float(v), 4) for v in lev_mean]
        lev_pcts["max_observed"] = round(float(np.max(leverage_history)), 4)

        result["mc_leverage_stats"] = {
            "margin_call_probability": round(float(np.mean(margin_call_count > 0)), 4),
            "mean_margin_calls": round(float(np.mean(margin_call_count)), 2),
            "max_margin_calls": int(np.max(margin_call_count)),
            "mean_total_liquidated": round(float(np.mean(total_liquidated)), 2),
            "leverage_history_percentiles": lev_pcts,
        }

        if rate_stress:
            stress = {}
            for label, delta in [
                ("base", 0.0),
                ("+200bps", 0.02),
                ("+400bps", 0.04),
            ]:
                sub = _forward_projection(
                    returns,
                    cpi_monthly,
                    weights,
                    initial_amount,
                    projection_years,
                    n_simulations,
                    block_min,
                    block_max,
                    rebalance,
                    borrow_rate=borrow_rate + delta,
                    maintenance_margin=maintenance_margin,
                    intra_month_proxy=intra_month_proxy,
                    intra_month_multiplier=intra_month_multiplier,
                    margin_call_action=margin_call_action,
                    rebalance_spread_pct=rebalance_spread_pct,
                    transaction_cost_fixed=transaction_cost_fixed,
                    rebalance_threshold=rebalance_threshold,
                    rate_stress=False,
                    seed=seed,
                )
                stress[label] = {
                    "rate": round(borrow_rate + delta, 4),
                    "p50_final": sub["percentiles"]["p50"][-1],
                    "p10_final": sub["percentiles"]["p10"][-1],
                    "p90_final": sub["percentiles"]["p90"][-1],
                    "transaction_cost_p50": sub["transaction_cost_summary"]["p50"],
                    "ruin_rate": sub["ruin_rate"],
                    "margin_call_probability": sub.get("mc_leverage_stats", {}).get("margin_call_probability", 0.0),
                }
            result["rate_stress"] = stress

    return result


class PortfolioOptimizer:
    def __init__(self, data_dir: str, data_source: str = "yfinance", provider=None):
        self.data_dir = data_dir
        self._data_source = data_source
        self._provider = provider

    def run(self, config: OptimizerConfig):
        """Michaud and Michaud (2008), "Efficient Asset Management", resampled efficient frontier."""

        def _prog(phase: str, current: int = 0, total: int = 0, detail: str = "") -> dict:
            return {"type": "progress", "phase": phase, "current": current, "total": total, "detail": detail}

        cfg = config

        if not cfg.tickers or len(set(cfg.tickers)) != len(cfg.tickers):
            raise OptimizerInputError("Optimizer tickers must be non-empty and unique")
        known_tickers = set(cfg.tickers)
        seen_constraints: set[str] = set()
        for constraint in cfg.constraints:
            if constraint.ticker not in known_tickers:
                raise OptimizerInputError(f"Asset constraint references unknown ticker {constraint.ticker!r}")
            if constraint.ticker in seen_constraints:
                raise OptimizerInputError(f"Duplicate asset constraint for ticker {constraint.ticker!r}")
            seen_constraints.add(constraint.ticker)
            if constraint.min_weight < 0 or constraint.max_weight < 0:
                raise OptimizerInputError(
                    "Strategy optimizer does not support short positions; use long-only constraints"
                )
            effective_max = (
                cfg.max_leverage if cfg.leverage_enabled and constraint.max_weight == 1.0 else constraint.max_weight
            )
            if constraint.min_weight > effective_max + 1e-12:
                raise OptimizerInputError(
                    f"Asset constraint minimum exceeds effective maximum for {constraint.ticker!r}"
                )
        if cfg.groups:
            try:
                _group_indices(cfg.groups, cfg.tickers)
            except ValueError as exc:
                raise OptimizerInputError(str(exc)) from exc
            for group in cfg.groups:
                effective_max = (
                    cfg.max_leverage if cfg.leverage_enabled and group.max_weight == 1.0 else group.max_weight
                )
                if group.min_weight > effective_max + 1e-12:
                    raise OptimizerInputError(f"Group {group.name!r} minimum exceeds effective maximum")
                if group.budget > 0 and not (group.min_weight - 1e-12 <= group.budget <= effective_max + 1e-12):
                    raise OptimizerInputError(
                        f"Group {group.name!r} exact budget conflicts with its effective min/max bounds"
                    )
        if cfg.objective == "hrp":
            nondefault_asset_constraints = any(
                abs(constraint.min_weight) > 1e-12 or abs(constraint.max_weight - 1.0) > 1e-12
                for constraint in cfg.constraints
            )
            nondefault_group_constraints = any(
                abs(group.min_weight) > 1e-12 or abs(group.max_weight - 1.0) > 1e-12 for group in cfg.groups
            )
            if nondefault_asset_constraints or nondefault_group_constraints:
                raise OptimizerInputError(
                    "HRP does not support asset or group min/max constraints; use exact group budgets or MVO"
                )

        download_tickers = list(cfg.tickers)
        if cfg.compare_spy and "SPY" not in download_tickers:
            download_tickers.append("SPY")

        for t in download_tickers:
            download_ticker(t, self.data_dir, data_source=self._data_source, provider=self._provider)
        if cfg.denomination == "USD":
            download_cpi(self.data_dir)

        nominal_returns, cpi_monthly_opt = load_data(
            self.data_dir,
            cfg.tickers,
            self._data_source,
            cfg.denomination,
        )
        if cfg.start_year is not None:
            mask = nominal_returns.index.year >= cfg.start_year
            nominal_returns = nominal_returns[mask]
            cpi_monthly_opt = cpi_monthly_opt[mask]
        if cfg.end_year is not None:
            mask = nominal_returns.index.year <= cfg.end_year
            nominal_returns = nominal_returns[mask]
            cpi_monthly_opt = cpi_monthly_opt[mask]
        returns = nominal_returns.values
        H = len(returns)
        n_tickers = len(cfg.tickers)
        if H < 2:
            raise OptimizerInputError("Not enough data for the selected optimization date range")
        if cfg.objective == "hrp" and cfg.hrp_kappa == 0 and cfg.bl_views:
            raise OptimizerInputError(
                "Black-Litterman views require a return-aware objective or HRP return tilt (hrp_kappa > 0)"
            )
        print(f"[optimizer] {n_tickers} tickers, {H} months of history")
        raw_mean_annual = np.mean(returns, axis=0) * 12.0
        raw_cov_annual = _validate_covariance(
            _annual_cov(returns),
            context="historical covariance",
            asset_names=cfg.tickers,
        )
        report_mean_annual = raw_mean_annual
        report_cov_annual = raw_cov_annual
        bl_mu_samples: list[np.ndarray] = []
        bl_sigma_samples: list[np.ndarray] = []
        bl_requested_view_count = len(cfg.bl_views)
        bl_applied_view_count = 0
        allocation_cluster_order: list[int] | None = None
        weight_uncertainty: dict | None = None

        default_upper = cfg.max_leverage if cfg.leverage_enabled else 1.0
        constraint_map = {}
        for ac in cfg.constraints:
            upper = ac.max_weight
            if cfg.leverage_enabled and upper == 1.0:
                upper = cfg.max_leverage
            constraint_map[ac.ticker] = (ac.min_weight, upper)
        bounds = [constraint_map.get(t, (0.0, default_upper)) for t in cfg.tickers]

        bounds_unleveraged = []
        for t in cfg.tickers:
            lo, hi = constraint_map.get(t, (0.0, 1.0))
            bounds_unleveraged.append((lo, min(hi, 1.0)))

        leverage_range = (1.0, cfg.max_leverage) if cfg.leverage_enabled else None
        _borrow_rate = cfg.borrow_rate if cfg.leverage_enabled else 0.0
        fallback_count = 0
        ratio_objective = cfg.objective in ("sharpe", "sortino")
        has_positive_exact_budget = any(group.budget > 0 for group in cfg.groups)
        has_absolute_bounds = any(
            constraint.min_weight > 0 or constraint.max_weight != 1.0 for constraint in cfg.constraints
        ) or any(group.min_weight > 0 or group.max_weight != 1.0 for group in cfg.groups)
        ratio_requires_final_space = (
            cfg.leverage_enabled and ratio_objective and (has_positive_exact_budget or has_absolute_bounds)
        )
        hrp_requires_final_space = cfg.leverage_enabled and cfg.objective == "hrp" and has_positive_exact_budget
        if cfg.groups:
            if ratio_requires_final_space or hrp_requires_final_space:
                phase_bounds = bounds
                phase_gross_range = leverage_range
            elif ratio_objective or cfg.objective == "hrp":
                phase_bounds = bounds_unleveraged
                phase_gross_range = (1.0, 1.0)
            else:
                phase_bounds = bounds
                phase_gross_range = leverage_range if leverage_range is not None else (1.0, 1.0)
            try:
                _validate_group_feasibility(cfg.groups, cfg.tickers, phase_bounds, phase_gross_range)
            except ValueError as exc:
                raise OptimizerInputError(str(exc)) from exc

        if cfg.objective == "hrp" and cfg.hrp_kappa == 0:
            print("[optimizer] Computing deterministic HRP allocation...")
            yield _prog("optimize", 0, 1, "HRP allocation")
            cov_full = raw_cov_annual

            if cfg.groups and hrp_requires_final_space:
                selected = _grouped_hrp_leverage_search(
                    returns,
                    cov_full,
                    cfg.tickers,
                    cfg.groups,
                    cfg.max_leverage,
                    cfg.borrow_rate,
                    cfg.risk_free_rate,
                    bounds,
                )
                if selected is None:
                    raise OptimizerInputError(
                        "Leveraged grouped HRP has no feasible final allocation preserving absolute exact budgets"
                    )
                mean_w, hrp_order = selected
            elif cfg.groups:
                mean_w, hrp_order = _hrp_weights_grouped(cov_full, cfg.tickers, cfg.groups, return_order=True)
            else:
                mean_w, hrp_order = _hrp_weights(cov_full)
            allocation_cluster_order = hrp_order.astype(int).tolist()

            if cfg.leverage_enabled and not hrp_requires_final_space:
                best_L = _leverage_line_search(
                    returns,
                    mean_w,
                    cfg.max_leverage,
                    cfg.borrow_rate,
                    cfg.risk_free_rate,
                    criterion="sharpe",
                    bounds=bounds,
                    groups=cfg.groups if cfg.groups else None,
                    ticker_list=cfg.tickers if cfg.groups else None,
                )
                if best_L is None:
                    raise OptimizerInputError("HRP leverage ray has no feasible allocation")
                mean_w = mean_w * best_L

            converged = 1
            n_bootstrap_actual = 1

            optimal_weights = {}
            for i, t in enumerate(cfg.tickers):
                optimal_weights[t] = {
                    "weight": float(mean_w[i]),
                }

        elif cfg.objective == "hrp" and cfg.hrp_kappa > 0:
            kappa = cfg.hrp_kappa
            print(f"[optimizer] Return-tilted HRP (κ={kappa}), bootstrapping {cfg.n_bootstrap} return estimates...")

            cov_full = raw_cov_annual

            rng = np.random.default_rng(cfg.random_seed)
            sample_months = min(120, H // 2)
            if sample_months < 24:
                sample_months = min(H, 60)

            idx_matrix = generate_bootstrap_index_matrix(
                cfg.n_bootstrap,
                sample_months,
                H,
                cfg.block_min,
                cfg.block_max,
                rng,
            )

            all_weights = []
            bl_active = bool(cfg.bl_views)
            display_covariance = cov_full
            if bl_active:
                _display_mu, display_covariance, display_view_count = _apply_black_litterman(
                    cov_annual=cov_full,
                    views=cfg.bl_views,
                    tickers=cfg.tickers,
                    risk_free_rate=cfg.risk_free_rate,
                    delta=cfg.bl_risk_aversion,
                    tau=cfg.bl_tau,
                    return_view_count=True,
                )
                if display_view_count != bl_requested_view_count:
                    raise ValueError("Black-Litterman did not apply every requested view")
            if cfg.groups:
                display_target_gross = max(
                    1.0,
                    sum(group.budget for group in cfg.groups if group.budget > 0),
                )
                _display_weights, display_order = _hrp_weights_grouped(
                    display_covariance,
                    cfg.tickers,
                    cfg.groups,
                    return_order=True,
                    target_gross=display_target_gross,
                )
            else:
                _display_weights, display_order = _hrp_weights(display_covariance)
            allocation_cluster_order = display_order.astype(int).tolist()
            progress_cadence = _BootstrapProgressCadence()
            yield _prog("optimize", 0, cfg.n_bootstrap, "Bootstrap HRP")
            for i in range(cfg.n_bootstrap):
                sample = returns[idx_matrix[i]]
                cov_sample = _validate_covariance(
                    _annual_cov(sample), context="HRP bootstrap covariance", asset_names=cfg.tickers
                )
                try:
                    mu_shrunk = _shrink_returns(sample)
                except ValueError as exc:
                    raise OptimizerInputError(str(exc)) from exc
                cov_for_hrp = cov_full
                if bl_active:
                    mu_bl, sigma_bl, valid_view_count = _apply_black_litterman(
                        cov_annual=cov_sample,
                        views=cfg.bl_views,
                        tickers=cfg.tickers,
                        risk_free_rate=cfg.risk_free_rate,
                        delta=cfg.bl_risk_aversion,
                        tau=cfg.bl_tau,
                        return_view_count=True,
                    )
                    if valid_view_count != bl_requested_view_count:
                        raise ValueError("Black-Litterman did not apply every requested view")
                    bl_applied_view_count = valid_view_count
                    mu_shrunk = mu_bl
                    cov_for_hrp = sigma_bl
                    bl_mu_samples.append(mu_bl)
                    bl_sigma_samples.append(sigma_bl)

                if cfg.groups and hrp_requires_final_space:
                    selected = _grouped_hrp_leverage_search(
                        sample,
                        cov_for_hrp,
                        cfg.tickers,
                        cfg.groups,
                        cfg.max_leverage,
                        cfg.borrow_rate,
                        cfg.risk_free_rate,
                        bounds,
                        expected_returns=mu_shrunk,
                        kappa=kappa,
                    )
                    if selected is None:
                        continue
                    w, hrp_order = selected
                elif cfg.groups:
                    w, hrp_order = _hrp_weights_grouped(
                        cov_for_hrp,
                        cfg.tickers,
                        cfg.groups,
                        expected_returns=mu_shrunk,
                        kappa=kappa,
                        return_order=True,
                    )
                else:
                    w, hrp_order = _hrp_weights(cov_for_hrp, expected_returns=mu_shrunk, kappa=kappa)
                if cfg.leverage_enabled and not hrp_requires_final_space:
                    best_L = _leverage_line_search(
                        sample,
                        w,
                        cfg.max_leverage,
                        cfg.borrow_rate,
                        cfg.risk_free_rate,
                        criterion="sharpe",
                        bounds=bounds,
                        groups=cfg.groups if cfg.groups else None,
                        ticker_list=cfg.tickers if cfg.groups else None,
                    )
                    if best_L is None:
                        continue
                    w = w * best_L
                all_weights.append(w)
                if progress_cadence.due(i + 1, cfg.n_bootstrap):
                    yield _prog("optimize", i + 1, cfg.n_bootstrap, "Bootstrap HRP")

            if not all_weights:
                raise OptimizerInputError("No return-tilted HRP bootstrap produced a feasible allocation")
            weights_arr = np.array(all_weights)
            mean_w = np.mean(weights_arr, axis=0)
            if not _weights_are_feasible(
                mean_w,
                bounds if cfg.leverage_enabled else bounds_unleveraged,
                cfg.groups if cfg.groups else None,
                cfg.tickers if cfg.groups else None,
                gross_range=leverage_range if cfg.leverage_enabled else (1.0, 1.0),
                tolerance=2e-6,
            ):
                raise ValueError("Return-tilted HRP mean allocation violates final constraints")

            converged = len(all_weights)
            n_bootstrap_actual = cfg.n_bootstrap

            weight_uncertainty, uncertainty_scenarios = _joint_weight_uncertainty(
                weights_arr,
                cfg.tickers,
                bounds if cfg.leverage_enabled else bounds_unleveraged,
                cfg.groups if cfg.groups else None,
                leverage_range if cfg.leverage_enabled else (1.0, 1.0),
            )
            optimal_weights = {}
            for i, t in enumerate(cfg.tickers):
                optimal_weights[t] = {
                    "weight": float(mean_w[i]),
                    "median": float(uncertainty_scenarios["pc1_median"][i]),
                    "p10": float(uncertainty_scenarios["pc1_p10"][i]),
                    "p90": float(uncertainty_scenarios["pc1_p90"][i]),
                    "mean": float(mean_w[i]),
                }

        else:
            print(f"[optimizer] Running {cfg.n_bootstrap} bootstrap optimizations...")

            rng = np.random.default_rng(cfg.random_seed)
            sample_months = min(120, H // 2)
            if sample_months < 24:
                sample_months = min(H, 60)

            idx_matrix = generate_bootstrap_index_matrix(
                cfg.n_bootstrap,
                sample_months,
                H,
                cfg.block_min,
                cfg.block_max,
                rng,
            )

            all_weights = []
            converged = 0
            fallback_count = 0
            n_bootstrap_actual = cfg.n_bootstrap

            if cfg.leverage_enabled and ratio_objective and not ratio_requires_final_space:
                opt_leverage_range = None
                opt_borrow_rate = 0.0
                opt_bounds = bounds_unleveraged
            else:
                opt_leverage_range = leverage_range
                opt_borrow_rate = _borrow_rate
                opt_bounds = bounds

            bl_active = bool(cfg.bl_views)

            progress_cadence = _BootstrapProgressCadence()
            yield _prog("optimize", 0, cfg.n_bootstrap, f"Bootstrap {cfg.objective.capitalize()}")
            for i in range(cfg.n_bootstrap):
                sample = returns[idx_matrix[i]]
                cov_annual = _validate_covariance(
                    _annual_cov(sample), context="Michaud bootstrap covariance", asset_names=cfg.tickers
                )
                mean_monthly = np.mean(sample, axis=0)
                mean_annual = mean_monthly * 12
                if bl_active:
                    mu_bl, sigma_bl, valid_view_count = _apply_black_litterman(
                        cov_annual=cov_annual,
                        views=cfg.bl_views,
                        tickers=cfg.tickers,
                        risk_free_rate=cfg.risk_free_rate,
                        delta=cfg.bl_risk_aversion,
                        tau=cfg.bl_tau,
                        return_view_count=True,
                    )
                    if valid_view_count != bl_requested_view_count:
                        raise ValueError("Black-Litterman did not apply every requested view")
                    bl_applied_view_count = valid_view_count
                    sample = sample + (mu_bl / 12.0 - mean_monthly)
                    mean_annual = mu_bl
                    cov_annual = sigma_bl
                    bl_mu_samples.append(mu_bl)
                    bl_sigma_samples.append(sigma_bl)
                w = _optimize_single(
                    mean_annual,
                    cov_annual,
                    cfg.risk_free_rate,
                    opt_bounds,
                    cfg.objective,
                    sample,
                    groups=cfg.groups if cfg.groups else None,
                    ticker_list=cfg.tickers if cfg.groups else None,
                    leverage_range=opt_leverage_range,
                    borrow_rate=opt_borrow_rate,
                    cvar_alpha=cfg.cvar_alpha,
                )
                if w is None and opt_leverage_range is not None and not ratio_requires_final_space:
                    w = _optimize_single(
                        mean_annual,
                        cov_annual,
                        cfg.risk_free_rate,
                        bounds_unleveraged,
                        cfg.objective,
                        sample,
                        groups=cfg.groups if cfg.groups else None,
                        ticker_list=cfg.tickers if cfg.groups else None,
                        cvar_alpha=cfg.cvar_alpha,
                    )
                    if w is not None:
                        fallback_count += 1
                if w is not None and cfg.leverage_enabled and ratio_objective and not ratio_requires_final_space:
                    w = w / _gross_weight(w)
                    best_L = _leverage_line_search(
                        sample,
                        w,
                        cfg.max_leverage,
                        cfg.borrow_rate,
                        cfg.risk_free_rate,
                        criterion=cfg.objective,
                        bounds=bounds,
                        groups=cfg.groups if cfg.groups else None,
                        ticker_list=cfg.tickers if cfg.groups else None,
                    )
                    w = None if best_L is None else w * best_L
                if w is not None:
                    all_weights.append(w)
                    converged += 1
                if progress_cadence.due(i + 1, cfg.n_bootstrap):
                    yield _prog("optimize", i + 1, cfg.n_bootstrap, f"Bootstrap {cfg.objective.capitalize()}")

            if converged == 0:
                yield {
                    "type": "result",
                    "data": {
                        "optimal_weights": {},
                        "frontier": [],
                        "converged": 0,
                        "n_bootstrap": cfg.n_bootstrap,
                        "objective": cfg.objective,
                        "portfolio_stats": {},
                        "individual_assets": [],
                        "stats": {},
                        "dates": [],
                        "wealth_nominal": [],
                        "wealth_real": [],
                        "drawdown": [],
                        "annual_returns": [],
                        "annual_income": [],
                        "comparisons": {},
                        "initial_amount": cfg.initial_amount,
                        "bl_requested_view_count": bl_requested_view_count,
                        "bl_applied_view_count": bl_applied_view_count,
                        "return_model": "black_litterman" if bl_applied_view_count else "historical",
                        "error": (
                            "No optimizations converged: Sortino is undefined for feasible portfolios"
                            if cfg.objective == "sortino"
                            else "No optimizations converged"
                        ),
                    },
                }
                return

            weights_arr = np.array(all_weights)

            mean_w = np.mean(weights_arr, axis=0)
            if not _weights_are_feasible(
                mean_w,
                bounds if cfg.leverage_enabled else bounds_unleveraged,
                cfg.groups if cfg.groups else None,
                cfg.tickers if cfg.groups else None,
                gross_range=leverage_range if cfg.leverage_enabled else (1.0, 1.0),
                tolerance=2e-6,
            ):
                raise ValueError("Michaud mean allocation violates final constraints")

            if bl_mu_samples:
                report_mean_annual = np.mean(np.asarray(bl_mu_samples), axis=0)
                report_cov_annual = np.mean(np.asarray(bl_sigma_samples), axis=0)
            if (
                cfg.objective == "sharpe"
                and _net_excess_return(mean_w, report_mean_annual, cfg.risk_free_rate, _borrow_rate) <= 1e-10
            ):
                raise OptimizerInputError("Recommended Sharpe allocation has no positive net excess return")

            weight_uncertainty, uncertainty_scenarios = _joint_weight_uncertainty(
                weights_arr,
                cfg.tickers,
                bounds if cfg.leverage_enabled else bounds_unleveraged,
                cfg.groups if cfg.groups else None,
                leverage_range if cfg.leverage_enabled else (1.0, 1.0),
            )
            optimal_weights = {}
            for i, t in enumerate(cfg.tickers):
                optimal_weights[t] = {
                    "weight": float(mean_w[i]),
                    "median": float(uncertainty_scenarios["pc1_median"][i]),
                    "p10": float(uncertainty_scenarios["pc1_p10"][i]),
                    "p90": float(uncertainty_scenarios["pc1_p90"][i]),
                    "mean": float(mean_w[i]),
                }

        if bl_mu_samples:
            report_mean_annual = np.mean(np.asarray(bl_mu_samples), axis=0)
            report_cov_annual = np.mean(np.asarray(bl_sigma_samples), axis=0)
        report_returns = _mean_shift_returns(returns, report_mean_annual)
        port_monthly = report_returns @ mean_w
        leverage_ratio = _gross_weight(mean_w)
        borrow_cost_monthly = _borrow_rate / 12.0 * max(leverage_ratio - 1.0, 0.0)
        expected_return = float(mean_w @ report_mean_annual) - _borrow_rate * max(leverage_ratio - 1.0, 0.0)
        expected_var = max(float(mean_w @ report_cov_annual @ mean_w), 0.0)
        expected_risk = float(np.sqrt(expected_var))

        rf_monthly = cfg.risk_free_rate / 12
        excess = port_monthly - rf_monthly - borrow_cost_monthly
        std_excess = float(np.std(excess, ddof=1))
        port_sharpe = float((np.mean(excess) / std_excess) * np.sqrt(12)) if std_excess > 1e-10 else None
        port_net = port_monthly - borrow_cost_monthly
        port_sortino = sortino_ratio(port_net, annualize=True)

        port_cvar_monthly = _empirical_cvar(port_net, cfg.cvar_alpha)
        port_var_monthly = float(-np.quantile(port_net, cfg.cvar_alpha))

        portfolio_stats = {
            "expected_return": round(expected_return, 6),
            "expected_risk": round(expected_risk, 6),
            "sharpe": round(port_sharpe, 4) if port_sharpe is not None else None,
            "sortino": round(port_sortino, 4) if port_sortino is not None else None,
            "cvar_monthly": round(port_cvar_monthly, 6),
            "var_monthly": round(port_var_monthly, 6),
            "cvar_alpha": float(cfg.cvar_alpha),
        }

        individual_assets = []
        for i, t in enumerate(cfg.tickers):
            asset_ret = float(report_mean_annual[i])
            asset_risk = float(np.sqrt(max(report_cov_annual[i, i], 0.0)))
            individual_assets.append(
                {
                    "ticker": t,
                    "return": round(asset_ret, 6),
                    "risk": round(asset_risk, 6),
                }
            )

        corr_full, dist_full = _corr_distance(np.corrcoef(returns, rowvar=False), n_tickers)
        if n_tickers == 1:
            cluster_order = [0]
        elif cfg.objective == "hrp" and allocation_cluster_order is not None:
            cluster_order = allocation_cluster_order
        else:
            link_full = linkage(pdist(dist_full, metric="euclidean"), method="single")
            cluster_order = leaves_list(link_full).astype(int).tolist()

        yield _prog("frontier", 0, 1, "Efficient frontier")
        cml = None
        cml_status: dict[str, bool | str | None] | None = None
        if cfg.objective == "hrp":
            frontier = []
        else:
            mean_full = report_mean_annual
            cov_full = report_cov_annual
            frontier = _compute_frontier(
                mean_full,
                cov_full,
                bounds,
                n_points=50,
                leverage_range=leverage_range,
                borrow_rate=_borrow_rate,
                groups=cfg.groups if cfg.groups else None,
                ticker_list=cfg.tickers if cfg.groups else None,
            )
            if cfg.leverage_enabled:
                try:
                    cml = _compute_cml(
                        mean_full,
                        cov_full,
                        bounds,
                        cfg.risk_free_rate,
                        cfg.max_leverage,
                        cfg.borrow_rate,
                        groups=cfg.groups if cfg.groups else None,
                        ticker_list=cfg.tickers if cfg.groups else None,
                    )
                except CMLUnavailableError as exc:
                    if cfg.objective == "sharpe":
                        raise
                    cml_status = {"available": False, "reason": exc.reason}
                else:
                    cml_status = {"available": True, "reason": None}
                    cml["tangency"]["weights"] = {
                        cfg.tickers[int(index)]: weight for index, weight in cml["tangency"]["weights"].items()
                    }
                    for point in cml["cml_points"]:
                        point["weights"] = {
                            cfg.tickers[int(index)]: weight for index, weight in point["weights"].items()
                        }

            for pt in frontier:
                named_weights = {}
                for idx_str, w_val in pt["weights"].items():
                    named_weights[cfg.tickers[int(idx_str)]] = w_val
                pt["weights"] = named_weights

        yield _prog("backtest", 0, 1, "Backtesting allocation")
        print("[optimizer] Backtesting recommended allocation...")

        total_ret, price_ret, cpi_monthly = load_backtest_data(
            self.data_dir,
            cfg.tickers,
            self._data_source,
            cfg.denomination,
        )

        if cfg.start_year is not None:
            mask = total_ret.index.year >= cfg.start_year
            total_ret, price_ret, cpi_monthly = total_ret[mask], price_ret[mask], cpi_monthly[mask]
        if cfg.end_year is not None:
            mask = total_ret.index.year <= cfg.end_year
            total_ret, price_ret, cpi_monthly = total_ret[mask], price_ret[mask], cpi_monthly[mask]
        if len(total_ret) < 2:
            raise OptimizerInputError("Not enough data for the selected backtest date range")

        dates = total_ret.index
        ticker_idx = {t: i for i, t in enumerate(cfg.tickers)}
        n_all = len(cfg.tickers)

        weights_full = np.zeros(n_all)
        for i, t in enumerate(cfg.tickers):
            weights_full[ticker_idx[t]] = mean_w[i]

        total_arr = total_ret.values
        price_arr = price_ret.values
        cpi_arr = cpi_monthly.values

        wealth, rets, dd, income, accounting_info, monthly_cashflows = _simulate_portfolio(
            total_arr,
            price_arr,
            cpi_arr,
            weights_full,
            cfg.initial_amount,
            cfg.rebalance,
            "none",
            0,
            False,
            borrow_rate=_borrow_rate,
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
            spy_wealth, spy_rets, spy_dd, _, spy_accounting, _ = _simulate_portfolio(
                spy_total_arr,
                spy_price_arr,
                spy_cpi_arr,
                np.array([1.0]),
                cfg.initial_amount,
                cfg.rebalance,
                "none",
                0,
                False,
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
                initial_amount=cfg.initial_amount,
            )
            spy_real = spy_wealth / np.cumprod(1.0 + spy_cpi_arr)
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
            eq_w = np.zeros(n_all)
            for t in cfg.tickers:
                eq_w[ticker_idx[t]] = 1.0 / len(cfg.tickers)
            eq_wealth, eq_rets, eq_dd, _, eq_accounting, _ = _simulate_portfolio(
                total_arr,
                price_arr,
                cpi_arr,
                eq_w,
                cfg.initial_amount,
                cfg.rebalance,
                "none",
                0,
                False,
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

        projection = None
        if cfg.projection_years > 0:
            yield _prog("projection", 0, 1, "Forward projection")
            print(f"[optimizer] Running {cfg.n_projections} forward projections over {cfg.projection_years} years...")
            projection = _forward_projection(
                report_returns,
                cpi_monthly_opt.values,
                mean_w,
                cfg.initial_amount,
                cfg.projection_years,
                cfg.n_projections,
                cfg.block_min,
                cfg.block_max,
                cfg.rebalance,
                borrow_rate=_borrow_rate,
                maintenance_margin=cfg.maintenance_margin,
                intra_month_proxy=cfg.intra_month_proxy if cfg.leverage_enabled else False,
                intra_month_multiplier=cfg.intra_month_multiplier,
                margin_call_action=cfg.margin_call_action,
                rebalance_spread_pct=cfg.rebalance_spread_pct,
                transaction_cost_fixed=cfg.transaction_cost_fixed,
                rebalance_threshold=cfg.rebalance_threshold,
                rate_stress=cfg.rate_stress if cfg.leverage_enabled else False,
                seed=strategy_projection_seed(cfg.random_seed),
            )

        result = {
            "optimal_weights": optimal_weights,
            "frontier": frontier,
            "converged": converged,
            "n_bootstrap": n_bootstrap_actual,
            "objective": cfg.objective,
            "portfolio_stats": portfolio_stats,
            "individual_assets": individual_assets,
            "correlation_matrix": corr_full.round(4).tolist(),
            "cluster_order": cluster_order,
            "tickers": list(cfg.tickers),
            "hrp_kappa": cfg.hrp_kappa,
            "bl_requested_view_count": bl_requested_view_count,
            "bl_applied_view_count": bl_applied_view_count,
            "return_model": "black_litterman" if bl_applied_view_count else "historical",
            "random_seed": cfg.random_seed,
            "dates": [str(d.date()) for d in dates],
            "wealth_nominal": [round(float(v), 2) for v in wealth],
            "wealth_real": [round(float(v), 2) for v in wealth_real],
            "drawdown": [round(float(v), 6) for v in dd],
            "annual_returns": annual_returns,
            "annual_income": annual_income,
            "stats": stats,
            "comparisons": comparisons,
            "rebalance": cfg.rebalance,
            "transaction_costs": accounting_info.get("transaction_costs", 0.0),
            "transaction_cost_minor_units": accounting_info.get("transaction_cost_minor_units", 0),
            "transaction_cost_breakdown": accounting_info.get("transaction_cost_breakdown", {}),
            "transaction_cost_breakdown_minor_units": accounting_info.get(
                "transaction_cost_breakdown_minor_units",
                {},
            ),
            "transaction_cost_components": accounting_info.get("transaction_cost_components", {}),
            "transaction_cost_components_minor_units": accounting_info.get(
                "transaction_cost_components_minor_units",
                {},
            ),
            "transaction_order_count": accounting_info.get("transaction_order_count", 0),
            "transaction_order_breakdown": accounting_info.get("transaction_order_breakdown", {}),
            "transaction_cost_assumptions": {
                "spread_pct": cfg.rebalance_spread_pct,
                "fixed_per_order": cfg.transaction_cost_fixed,
                "fixed_fee_denomination": cfg.denomination,
                "minimum_order_notional": _MIN_EXECUTED_ORDER_NOTIONAL,
                "initial_purchases_charged": True,
                "terminal_liquidation_charged": False,
            },
            "initial_amount": cfg.initial_amount,
            "data_source": self._data_source,
            "history_months": H,
            "history_start": str(dates[0].date()),
            "history_end": str(dates[-1].date()),
            "estimated_cpi_months": (
                estimated_cpi_months(self.data_dir, dates[0], dates[-1]) if cfg.denomination == "USD" else []
            ),
        }

        if projection:
            result["projection"] = projection
        if weight_uncertainty is not None:
            result["weight_uncertainty"] = weight_uncertainty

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

        if cfg.leverage_enabled:
            result["leverage_stats"] = {
                "leverage_ratio": round(leverage_ratio, 4),
                "borrow_rate": cfg.borrow_rate,
                "maintenance_margin": cfg.maintenance_margin,
                "annual_borrow_cost": round(cfg.borrow_rate * max(leverage_ratio - 1.0, 0.0), 6),
            }
            if cfg.objective != "hrp":
                result["leverage_stats"]["fallback_count"] = fallback_count
                if cml_status is not None:
                    result["cml_status"] = cml_status
            if cml:
                result["cml"] = cml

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
            dividend_returns = np.maximum(np.random.normal(0.002, 0.001, n), 0.0)
            adj_close = close * np.cumprod(1 + dividend_returns)
            ticker_path = _ticker_csv_write_path(tmpdir, tkr, "yfinance")
            pd.DataFrame(
                {
                    "Date": dates,
                    "Close": close,
                    "Adj Close": adj_close,
                    "Dividends": close * dividend_returns,
                }
            ).to_csv(ticker_path, index=False)
            _write_ticker_manifest(ticker_path, tkr, "yfinance", STRATEGY_HISTORY_START, "USD")
        cpi_vals = 100 * np.cumprod(1 + np.random.normal(0.025 / 12, 0.002, n))
        pd.DataFrame({"Date": dates, "CPI": cpi_vals}).to_csv(_inflation_csv_write_path(tmpdir), index=False)
        data_dir = tmpdir

    def consume_run(optimizer, config):
        result = None
        for msg in optimizer.run(config):
            if msg.get("type") == "result":
                result = msg["data"]
        return result

    cfg = OptimizerConfig(
        tickers=["SPY", "GLD", "EFA"],
        objective="sharpe",
        risk_free_rate=0.04,
        n_bootstrap=100,
        block_min=6,
        block_max=24,
        compare_spy=True,
        compare_equal=True,
    )
    opt = PortfolioOptimizer(data_dir)
    r = consume_run(opt, cfg)
    print("\n=== SHARPE (Michaud) ===")
    print(f"Converged: {r['converged']}/{r['n_bootstrap']}")
    print("Recommended Allocation:")
    for t, w in r["optimal_weights"].items():
        print(f"  {t}: {w['weight']:.1%}  (joint PC1 p10/p90 scenarios: {w.get('p10', 0):.1%} – {w.get('p90', 0):.1%})")
    print(f"Frontier: {len(r['frontier'])} points")

    cfg_hrp = OptimizerConfig(
        tickers=["SPY", "GLD", "EFA"],
        objective="hrp",
        block_min=6,
        block_max=24,
    )
    r2 = consume_run(opt, cfg_hrp)
    print("\n=== HRP (deterministic) ===")
    print(f"Converged: {r2['converged']}/{r2['n_bootstrap']}")
    for t, w in r2["optimal_weights"].items():
        print(f"  {t}: {w['weight']:.1%}")
    assert r2["converged"] == 1, "HRP should be deterministic (converged=1)"

    cfg_grp = OptimizerConfig(
        tickers=["SPY", "GLD", "EFA"],
        objective="hrp",
        groups=[
            AssetGroup(name="Equity", tickers=["SPY", "EFA"], budget=0.7),
            AssetGroup(name="Alternative", tickers=["GLD"], budget=0.3),
        ],
        block_min=6,
        block_max=24,
    )
    r3 = consume_run(opt, cfg_grp)
    print("\n=== HRP (grouped: Equity 70%, Alt 30%) ===")
    for t, w in r3["optimal_weights"].items():
        print(f"  {t}: {w['weight']:.1%}")
    gld_w = r3["optimal_weights"]["GLD"]["weight"]
    assert abs(gld_w - 0.3) < 0.01, f"GLD should be ~30% but got {gld_w:.1%}"

    cfg_proj = OptimizerConfig(
        tickers=["SPY", "GLD", "EFA"],
        objective="hrp",
        projection_years=10,
        n_projections=500,
        block_min=6,
        block_max=24,
    )
    r4 = consume_run(opt, cfg_proj)
    print("\n=== HRP + Forward Projection ===")
    assert "projection" in r4, "Should have projection data"
    proj = r4["projection"]
    print(f"Projection: {proj['n_simulations']} sims, {proj['projection_months']} months")
    print(f"Median final: ${proj['percentiles']['p50'][-1]:,.0f}")
    print(f"P10 final: ${proj['percentiles']['p10'][-1]:,.0f}")
    print(f"P90 final: ${proj['percentiles']['p90'][-1]:,.0f}")

    cfg_tilt = OptimizerConfig(
        tickers=["SPY", "GLD", "EFA"],
        objective="hrp",
        hrp_kappa=2.0,
        n_bootstrap=100,
        block_min=6,
        block_max=24,
    )
    r5 = consume_run(opt, cfg_tilt)
    print("\n=== HRP Return-Tilted (κ=2.0) ===")
    print(f"Converged: {r5['converged']}/{r5['n_bootstrap']}")
    for t, w in r5["optimal_weights"].items():
        ci = f"  (joint PC1 p10/p90 scenarios: {w.get('p10', 0):.1%} – {w.get('p90', 0):.1%})" if "p10" in w else ""
        print(f"  {t}: {w['weight']:.1%}{ci}")
    assert r5["converged"] == 100, "Return-tilted HRP should converge all bootstrap samples"
    assert "p10" in list(r5["optimal_weights"].values())[0], "Return-tilted HRP should have joint scenarios"
    assert r5["hrp_kappa"] == 2.0, "Response should include hrp_kappa"

    weight_diffs = {
        ticker: abs(r2["optimal_weights"][ticker]["weight"] - r5["optimal_weights"][ticker]["weight"])
        for ticker in cfg_tilt.tickers
    }
    max_ticker = max(weight_diffs, key=weight_diffs.get)
    max_diff = weight_diffs[max_ticker]
    print(f"Largest pure-vs-tilted change: {max_ticker} {max_diff:.1%}")
    assert max_diff > 0.01, f"κ=2 should change at least one weight by >1pp, got {max_diff:.1%}"
    print("  → Return tilt meaningfully changed allocation ✓")

    print("\nOK")
