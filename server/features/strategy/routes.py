import json
import logging
import os
import re as _re
import tempfile
import time
import traceback
import uuid
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from starlette.concurrency import run_in_threadpool

from server.features.strategy import provenance as strategy_provenance
from server.platform import data_source as data_source_rules
from server.platform import runtime, ticker_rules
from server.platform.lazy import _LazyCallable, _LazyModule
from server.platform.market_data import access as market_access
from server.plugins import market as market_plugins

logger = logging.getLogger(__name__)

router = APIRouter()


PortfolioOptimizer = None


def _load_backtest():
    from server.features.strategy import backtest

    return backtest


def _load_clustering():
    from server.features.strategy import clustering

    return clustering


def _load_engine():
    from server.features.retirement import engine

    return engine


_backtest = _LazyModule(_load_backtest)
_clustering = _LazyModule(_load_clustering)
_engine = _LazyModule(_load_engine)
strategy_projection_seed = _LazyCallable(_engine, "strategy_projection_seed")
TickerWeight = _LazyCallable(_engine, "TickerWeight")

BacktestConfig = _LazyCallable(_backtest, "BacktestConfig")
BacktestEngine = _LazyCallable(_backtest, "BacktestEngine")
ClusterConfig = _LazyCallable(_clustering, "ClusterConfig")
UniverseClusterer = _LazyCallable(_clustering, "UniverseClusterer")


def _strategy_unexpected_error_frame(label: str, exc: Exception) -> dict[str, str]:
    diagnostic_id = uuid.uuid4().hex[:12]
    logger.exception("%s failed [diagnostic %s]", label, diagnostic_id)
    frame = {
        "type": "error",
        "detail": f"{label} failed unexpectedly (diagnostic {diagnostic_id}).",
        "diagnostic_id": diagnostic_id,
    }
    if os.environ.get("MERIDIAN_DEV_MODE") != "1":
        return frame

    technical = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    sensitive_paths = {Path.cwd(), Path.home(), Path(runtime.get_data_dir())}
    sensitive_values = {str(path) for path in sensitive_paths if str(path) and str(path) != path.anchor}
    api_key = os.environ.get("SHARADAR_API_KEY", "").strip()
    if api_key:
        sensitive_values.add(api_key)
    for value in sorted(sensitive_values, key=len, reverse=True):
        technical = technical.replace(value, "<redacted>")
    technical = _re.sub(r"https?://\S+", "<redacted-url>", technical)
    technical = _re.sub(
        r"(?i)(api[_-]?key|token|secret|authorization)(\s*[:=]\s*)[^\s,;]+",
        r"\1\2<redacted>",
        technical,
    )
    technical = _re.sub(
        r"(?<![\w])/(?:[^/\s\"'<>:]+/)+[^/\s\"'<>:,)]*",
        "<redacted-path>",
        technical,
    )
    technical = _re.sub(
        r"\b[A-Za-z]:\\(?:[^\\\s\"'<>:]+\\)+[^\\\s\"'<>:,)]*",
        "<redacted-path>",
        technical,
    )
    frame["technical_detail"] = technical[-6000:]
    return frame


class StrategyRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class BacktestWeightModel(StrategyRequestModel):
    ticker: str = Field(min_length=1, max_length=ticker_rules._MAX_TICKER_LENGTH)
    weight: float = Field(
        strict=True,
        ge=0.0,
        le=10.0,
        allow_inf_nan=False,
        description="Non-negative allocation; zero rows are retained but excluded from computation",
    )

    @field_validator("ticker")
    @classmethod
    def validate_ticker(cls, v: str) -> str:
        return ticker_rules._validate_tickers_regex([v], canonicalize=True)[0]


class BacktestCashflowModel(StrategyRequestModel):
    mode: str = "none"
    monthly_amount: float = Field(default=0.0, strict=True, ge=0.0, le=1e9, allow_inf_nan=False)
    inflation_adjust: bool = False

    @field_validator("mode")
    @classmethod
    def validate_mode(cls, v: str) -> str:
        if v not in {"none", "contribute"}:
            raise ValueError(f"cashflow.mode must be 'none' or 'contribute', got {v!r}")
        return v


class BacktestRequest(StrategyRequestModel):
    weights: list[BacktestWeightModel] = Field(min_length=1, max_length=500)

    @field_validator("weights")
    @classmethod
    def validate_weight_tickers(cls, v: list[BacktestWeightModel]) -> list[BacktestWeightModel]:
        ticker_rules._validate_tickers_regex([w.ticker for w in v])
        seen: set[str] = set()
        dups: list[str] = []
        for w in v:
            t = w.ticker.upper()
            if t in seen and t not in dups:
                dups.append(t)
            seen.add(t)
        if dups:
            raise ValueError(f"weights contains duplicate tickers: {dups[:5]} — combine into one entry")
        return v

    initial_amount: float = Field(default=600_000.0, strict=True, gt=0.0, le=1e12, allow_inf_nan=False)
    start_year: int | None = Field(default=None, strict=True, ge=1900, le=2200)
    end_year: int | None = Field(default=None, strict=True, ge=1900, le=2200)
    rebalance: str = "annual"
    cashflow: BacktestCashflowModel = BacktestCashflowModel()
    compare_spy: bool = False
    compare_equal: bool = False
    risk_free_rate: float = Field(default=0.04, strict=True, ge=-0.05, le=0.50, allow_inf_nan=False)
    monte_carlo: bool = False
    n_mc_simulations: int = Field(default=2000, strict=True, ge=1, le=20_000)
    mc_simulation_years: int = Field(default=30, strict=True, ge=1, le=100)
    mc_block_min: int = Field(default=6, strict=True, ge=1, le=120)
    mc_block_max: int = Field(default=24, strict=True, ge=1, le=120)
    mc_seed: int = Field(default=42, strict=True, ge=0, le=4_294_967_295)
    data_source: str = "yfinance"
    denomination: Literal["USD", "EUR"] = "USD"
    leverage_enabled: bool = False
    max_leverage: float = Field(default=1.5, strict=True, ge=1.0, le=2.0, allow_inf_nan=False)
    borrow_rate: float = Field(default=0.035, strict=True, ge=0.0, le=0.20, allow_inf_nan=False)
    maintenance_margin: float = Field(default=0.25, strict=True, ge=0.10, le=0.40, allow_inf_nan=False)
    margin_call_action: str = "deleverage"
    rebalance_spread_pct: float = Field(default=0.001, strict=True, ge=0.0, le=0.01, allow_inf_nan=False)
    transaction_cost_fixed: float = Field(default=0.0, strict=True, ge=0.0, le=100.0, allow_inf_nan=False)
    rebalance_threshold: float = Field(default=0.10, strict=True, ge=0.01, le=0.50, allow_inf_nan=False)
    intra_month_proxy: bool = True
    intra_month_multiplier: float = Field(default=1.5, strict=True, ge=1.0, le=3.0, allow_inf_nan=False)
    rate_stress: bool = False
    rolling_windows: list[int] = Field(default_factory=list, max_length=4)

    @field_validator("margin_call_action")
    @classmethod
    def validate_margin_call_action(cls, v: str) -> str:
        if v not in {"deleverage", "partial"}:
            raise ValueError("margin_call_action must be 'deleverage' or 'partial'")
        return v

    @field_validator("rebalance")
    @classmethod
    def validate_rebalance(cls, v: str) -> str:
        if v not in {"annual", "quarterly", "threshold", "none"}:
            raise ValueError(f"rebalance must be one of 'annual'/'quarterly'/'threshold'/'none', got {v!r}")
        return v

    @field_validator("data_source")
    @classmethod
    def validate_data_source(cls, v: str) -> str:
        return data_source_rules._validate_data_source_value(v)

    @field_validator("rolling_windows")
    @classmethod
    def validate_rolling_windows(cls, v: list[int]) -> list[int]:
        for w in v:
            if w < 2 or w > 600:
                raise ValueError(f"rolling_windows entries must be in [2, 600], got {w}")
        return v

    @model_validator(mode="after")
    def validate_block_ordering(self) -> "BacktestRequest":
        if self.mc_block_min > self.mc_block_max:
            raise ValueError(f"mc_block_min ({self.mc_block_min}) must be ≤ mc_block_max ({self.mc_block_max})")
        if self.start_year is not None and self.end_year is not None and self.start_year > self.end_year:
            raise ValueError(f"start_year ({self.start_year}) must be ≤ end_year ({self.end_year})")
        if self.leverage_enabled and self.borrow_rate <= 0:
            raise ValueError("borrow_rate must be > 0 when leverage_enabled=True")
        return self

    @model_validator(mode="after")
    def validate_weight_sum(self) -> "BacktestRequest":
        gross = sum(abs(w.weight) for w in self.weights)
        net = sum(w.weight for w in self.weights)
        is_leveraged_config = self.leverage_enabled and self.borrow_rate > 0
        if is_leveraged_config:
            if gross < 1.0 - 1e-6 or gross > self.max_leverage + 1e-6:
                raise ValueError(
                    f"gross exposure is {gross:.4f}; with leverage enabled gross exposure must be in "
                    f"[1.0, max_leverage={self.max_leverage}]"
                )
        else:
            if abs(gross - 1.0) > 1e-6:
                raise ValueError(
                    f"gross exposure is {gross:.4f}; without leverage gross exposure must equal 1.0 "
                    f"(enable leverage to allow gross exposure > 1)"
                )
            if abs(net - 1.0) > 1e-6:
                raise ValueError(f"net exposure is {net:.4f}; without leverage net exposure must equal 1.0")
        return self


class AssetConstraintModel(StrategyRequestModel):
    ticker: str = Field(min_length=1, max_length=ticker_rules._MAX_TICKER_LENGTH)
    min_weight: float = Field(default=0.0, strict=True, ge=0.0, le=10.0, allow_inf_nan=False)
    max_weight: float = Field(default=1.0, strict=True, ge=0.0, le=10.0, allow_inf_nan=False)

    @field_validator("ticker")
    @classmethod
    def validate_ticker(cls, v: str) -> str:
        return ticker_rules._validate_tickers_regex([v], canonicalize=True)[0]

    @model_validator(mode="after")
    def validate_weight_order(self) -> "AssetConstraintModel":
        if self.max_weight != 1.0 and self.min_weight > self.max_weight:
            raise ValueError("AssetConstraintModel.min_weight must be <= max_weight")
        return self


class AssetGroupModel(StrategyRequestModel):
    name: str = Field(min_length=1, max_length=100)
    tickers: list[str] = Field(min_length=1, max_length=500)
    budget: float = Field(default=0.0, strict=True, ge=0.0, le=2.0, allow_inf_nan=False)
    min_weight: float = Field(default=0.0, strict=True, ge=0.0, le=10.0, allow_inf_nan=False)
    max_weight: float = Field(default=1.0, strict=True, ge=0.0, le=10.0, allow_inf_nan=False)

    @field_validator("tickers")
    @classmethod
    def validate_tickers(cls, v: list[str]) -> list[str]:
        return ticker_rules._validate_tickers_regex(v, canonicalize=True)

    @model_validator(mode="after")
    def validate_weight_order(self) -> "AssetGroupModel":
        if self.max_weight != 1.0 and self.min_weight > self.max_weight:
            raise ValueError("AssetGroupModel.min_weight must be <= max_weight")
        return self


class BLViewAssetModel(StrategyRequestModel):
    ticker: str = Field(min_length=1, max_length=ticker_rules._MAX_TICKER_LENGTH)
    weight: float = Field(default=1.0, strict=True, ge=-10.0, le=10.0, allow_inf_nan=False)

    @field_validator("ticker")
    @classmethod
    def validate_ticker(cls, v: str) -> str:
        return ticker_rules._validate_tickers_regex([v], canonicalize=True)[0]


class BLViewModel(StrategyRequestModel):
    """Black-Litterman view (He and Litterman, 1999; Idzorek, 2005)."""

    assets: list[BLViewAssetModel] = Field(min_length=1, max_length=500)
    q: float = Field(default=0.0, strict=True, ge=-1.0, le=1.0, allow_inf_nan=False)
    confidence: float = Field(default=0.5, strict=True, ge=0.01, le=0.99, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_row_sum(self) -> "BLViewModel":
        """He and Litterman (1999): a P row sums to 1 (absolute view) or 0 (relative view)."""
        ticker_rules._reject_duplicate_tickers([asset.ticker for asset in self.assets], "bl_view.assets")
        row_sum = sum(a.weight for a in self.assets)
        if not (abs(row_sum) <= 1e-6 or abs(row_sum - 1.0) <= 1e-6):
            raise ValueError("BL view asset weights must sum to 1.0 for absolute views or 0.0 for relative views")
        return self


def _validate_optimize_constraint_capacity(
    tickers: list[str],
    constraints: list[AssetConstraintModel],
    groups: list[AssetGroupModel],
    *,
    leverage_enabled: bool,
    max_leverage: float,
) -> None:
    required_gross = (1.0, max_leverage if leverage_enabled else 1.0)
    default_upper = required_gross[1]
    constraint_map = {constraint.ticker: constraint for constraint in constraints}
    asset_intervals: dict[str, tuple[float, float]] = {}
    for ticker in tickers:
        constraint = constraint_map.get(ticker)
        if constraint is None:
            asset_intervals[ticker] = (0.0, default_upper)
            continue
        upper = max_leverage if leverage_enabled and constraint.max_weight == 1.0 else constraint.max_weight
        asset_intervals[ticker] = (constraint.min_weight, upper)

    component_intervals: list[tuple[float, float]] = []
    grouped_tickers: set[str] = set()
    for group in groups:
        member_lower = sum(asset_intervals[ticker][0] for ticker in group.tickers)
        member_upper = sum(asset_intervals[ticker][1] for ticker in group.tickers)
        group_upper = max_leverage if leverage_enabled and group.max_weight == 1.0 else group.max_weight
        required_lower = group.budget if group.budget > 0.0 else group.min_weight
        required_upper = group.budget if group.budget > 0.0 else group_upper
        lower = max(member_lower, required_lower)
        upper = min(member_upper, required_upper)
        if lower > upper + 1e-9:
            raise ValueError(
                "optimizer constraint system is infeasible: "
                f"group {group.name!r} member capacity [{member_lower:.4f}, {member_upper:.4f}] does not intersect "
                f"its required range [{required_lower:.4f}, {required_upper:.4f}] from group min/max and exact budget"
            )
        component_intervals.append((lower, upper))
        grouped_tickers.update(group.tickers)

    component_intervals.extend(asset_intervals[ticker] for ticker in tickers if ticker not in grouped_tickers)
    attainable_lower = sum(interval[0] for interval in component_intervals)
    attainable_upper = sum(interval[1] for interval in component_intervals)
    if attainable_lower > required_gross[1] + 1e-9 or attainable_upper < required_gross[0] - 1e-9:
        raise ValueError(
            "optimizer constraint system is infeasible: combined asset/group capacity admits gross exposure "
            f"[{attainable_lower:.4f}, {attainable_upper:.4f}], which does not intersect required gross exposure "
            f"[{required_gross[0]:.4f}, {required_gross[1]:.4f}]"
        )


class OptimizeRequest(StrategyRequestModel):
    tickers: list[str] = Field(min_length=1, max_length=500)
    constraints: list[AssetConstraintModel] = Field(default_factory=list, max_length=500)
    groups: list[AssetGroupModel] = Field(default_factory=list, max_length=100)
    objective: str = "sharpe"

    @field_validator("tickers")
    @classmethod
    def validate_tickers(cls, v: list[str]) -> list[str]:
        cleaned = ticker_rules._validate_tickers_regex(v, canonicalize=True)
        ticker_rules._reject_duplicate_tickers(cleaned, "tickers")
        return cleaned

    @field_validator("constraints")
    @classmethod
    def validate_constraint_tickers(cls, v: list[AssetConstraintModel]) -> list[AssetConstraintModel]:
        tickers = ticker_rules._validate_tickers_regex([c.ticker for c in v], canonicalize=True)
        ticker_rules._reject_duplicate_tickers(tickers, "constraints")
        return v

    @field_validator("groups")
    @classmethod
    def validate_group_tickers(cls, v: list[AssetGroupModel]) -> list[AssetGroupModel]:
        for g in v:
            tickers = ticker_rules._validate_tickers_regex(g.tickers, canonicalize=True)
            ticker_rules._reject_duplicate_tickers(tickers, f"groups[{g.name!r}].tickers")
        return v

    risk_free_rate: float = Field(default=0.04, strict=True, ge=-0.05, le=0.50, allow_inf_nan=False)
    cvar_alpha: float = Field(default=0.05, strict=True, ge=0.01, le=0.20, allow_inf_nan=False)
    n_bootstrap: int = Field(default=2000, strict=True, ge=1, le=20_000)
    block_min: int = Field(default=6, strict=True, ge=1, le=120)
    block_max: int = Field(default=24, strict=True, ge=1, le=120)
    random_seed: int = Field(default=42, strict=True, ge=0, le=4_294_967_295)
    initial_amount: float = Field(default=600_000.0, strict=True, gt=0.0, le=1e12, allow_inf_nan=False)
    rebalance: str = "annual"
    start_year: int | None = Field(default=None, strict=True, ge=1900, le=2200)
    end_year: int | None = Field(default=None, strict=True, ge=1900, le=2200)
    compare_spy: bool = False
    compare_equal: bool = False
    hrp_kappa: float = Field(default=0.0, strict=True, ge=0.0, le=10.0, allow_inf_nan=False)
    projection_years: int = Field(default=0, strict=True, ge=0, le=100)
    n_projections: int = Field(default=5000, strict=True, ge=1, le=20_000)
    data_source: str = "yfinance"
    denomination: Literal["USD", "EUR"] = "USD"
    leverage_enabled: bool = False
    max_leverage: float = Field(default=1.5, strict=True, ge=1.0, le=2.0, allow_inf_nan=False)
    borrow_rate: float = Field(default=0.035, strict=True, ge=0.0, le=0.20, allow_inf_nan=False)
    maintenance_margin: float = Field(default=0.25, strict=True, ge=0.10, le=0.40, allow_inf_nan=False)
    margin_call_action: str = "deleverage"
    rebalance_spread_pct: float = Field(default=0.001, strict=True, ge=0.0, le=0.01, allow_inf_nan=False)
    transaction_cost_fixed: float = Field(default=0.0, strict=True, ge=0.0, le=100.0, allow_inf_nan=False)
    rebalance_threshold: float = Field(default=0.10, strict=True, ge=0.01, le=0.50, allow_inf_nan=False)
    intra_month_proxy: bool = True
    intra_month_multiplier: float = Field(default=1.5, strict=True, ge=1.0, le=3.0, allow_inf_nan=False)
    rate_stress: bool = False
    rolling_windows: list[int] = Field(default_factory=list, max_length=4)
    bl_views: list[BLViewModel] = Field(default_factory=list, max_length=20)
    bl_tau: float = Field(default=0.05, strict=True, ge=0.001, le=1.0, allow_inf_nan=False)
    bl_risk_aversion: float = Field(default=2.5, strict=True, ge=0.5, le=10.0, allow_inf_nan=False)

    @field_validator("rolling_windows")
    @classmethod
    def validate_rolling_windows(cls, v: list[int]) -> list[int]:
        for w in v:
            if w < 2 or w > 600:
                raise ValueError(f"rolling_windows entries must be in [2, 600], got {w}")
        return v

    @field_validator("objective")
    @classmethod
    def validate_objective(cls, v: str) -> str:
        if v not in {"sharpe", "sortino", "kelly", "hrp", "cvar"}:
            raise ValueError("objective must be 'sharpe', 'sortino', 'kelly', 'hrp', or 'cvar'")
        return v

    @field_validator("rebalance")
    @classmethod
    def validate_rebalance(cls, v: str) -> str:
        if v not in {"annual", "quarterly", "threshold", "none"}:
            raise ValueError(f"rebalance must be one of 'annual'/'quarterly'/'threshold'/'none', got {v!r}")
        return v

    @field_validator("data_source")
    @classmethod
    def validate_data_source(cls, v: str) -> str:
        return data_source_rules._validate_data_source_value(v)

    @field_validator("margin_call_action")
    @classmethod
    def validate_margin_call_action(cls, v: str) -> str:
        if v not in {"deleverage", "partial"}:
            raise ValueError("margin_call_action must be 'deleverage' or 'partial'")
        return v

    @model_validator(mode="after")
    def validate_block_ordering(self) -> "OptimizeRequest":
        if self.block_min > self.block_max:
            raise ValueError(f"block_min ({self.block_min}) must be ≤ block_max ({self.block_max})")
        if self.start_year is not None and self.end_year is not None and self.start_year > self.end_year:
            raise ValueError(f"start_year ({self.start_year}) must be ≤ end_year ({self.end_year})")
        if self.leverage_enabled and self.borrow_rate <= 0:
            raise ValueError("borrow_rate must be > 0 when leverage_enabled=True")
        if self.objective == "hrp" and self.hrp_kappa == 0 and self.bl_views:
            raise ValueError(
                "Black-Litterman views require a return-aware objective or HRP return tilt (hrp_kappa > 0)"
            )
        if self.objective == "hrp" and (
            any(c.min_weight != 0.0 or c.max_weight != 1.0 for c in self.constraints)
            or any(g.min_weight != 0.0 or g.max_weight != 1.0 for g in self.groups)
        ):
            raise ValueError(
                "objective='hrp' does not support per-asset or group min/max constraints; "
                "classical HRP has no canonical constrained solution"
            )
        max_total = self.max_leverage if (self.leverage_enabled and self.borrow_rate > 0) else 1.0
        explicit_group_budget = sum(g.budget for g in self.groups if g.budget > 0)
        if explicit_group_budget > max_total + 1e-9:
            raise ValueError(f"sum of positive group budgets must be <= feasible total ({max_total:.4f})")
        for group in self.groups:
            group_upper = self.max_leverage if self.leverage_enabled and group.max_weight == 1.0 else group.max_weight
            if group.min_weight > group_upper + 1e-9:
                raise ValueError(
                    f"group {group.name!r} min_weight ({group.min_weight:.4f}) exceeds its "
                    f"effective max_weight ({group_upper:.4f})"
                )
            if group.budget > 0 and not (group.min_weight - 1e-9 <= group.budget <= group_upper + 1e-9):
                raise ValueError(
                    f"group {group.name!r} exact budget ({group.budget:.4f}) must be within its "
                    f"effective min/max bounds [{group.min_weight:.4f}, {group_upper:.4f}]"
                )
        positive_mins = sum(c.min_weight for c in self.constraints if c.min_weight > 0)
        if positive_mins > max_total + 1e-9:
            raise ValueError(
                f"sum of positive constraint min_weights ({positive_mins:.4f}) exceeds the feasible "
                f"total ({max_total:.4f}); enable leverage with a higher max_leverage or relax min_weights"
            )
        constraint_map = {c.ticker: c for c in self.constraints}
        default_upper = self.max_leverage if self.leverage_enabled else 1.0
        positive_max_capacity = 0.0
        for ticker in self.tickers:
            constraint = constraint_map.get(ticker)
            if constraint is None:
                upper = default_upper
            elif self.leverage_enabled and constraint.max_weight == 1.0:
                upper = self.max_leverage
            else:
                upper = constraint.max_weight
            if constraint is not None and constraint.min_weight > upper + 1e-9:
                raise ValueError(
                    f"constraint {ticker!r} min_weight ({constraint.min_weight:.4f}) exceeds its "
                    f"effective max_weight ({upper:.4f})"
                )
            positive_max_capacity += max(upper, 0.0)
        if positive_max_capacity < 1.0 - 1e-9:
            raise ValueError(
                f"sum of constraint max_weights ({positive_max_capacity:.4f}) is below required 1.0 gross exposure"
            )
        ticker_set = set(self.tickers)
        unknown_constraints = sorted({c.ticker for c in self.constraints} - ticker_set)
        if unknown_constraints:
            raise ValueError(f"constraints reference tickers not present in tickers: {unknown_constraints[:5]}")
        ticker_rules._reject_duplicate_tickers([g.name for g in self.groups], "groups.name")
        grouped_tickers = [ticker for group in self.groups for ticker in group.tickers]
        ticker_rules._reject_duplicate_tickers(grouped_tickers, "groups ticker membership")
        unknown_group_tickers = sorted(set(grouped_tickers) - ticker_set)
        if unknown_group_tickers:
            raise ValueError(f"groups reference tickers not present in tickers: {unknown_group_tickers[:5]}")
        if (
            self.groups
            and set(grouped_tickers) == ticker_set
            and all(g.budget > 0 for g in self.groups)
            and explicit_group_budget < 1.0 - 1e-9
        ):
            raise ValueError(
                "exhaustive positive group budgets must sum to at least 1.0 gross exposure; "
                "use a zero-budget group to allocate the remainder automatically"
            )
        _validate_optimize_constraint_capacity(
            self.tickers,
            self.constraints,
            self.groups,
            leverage_enabled=self.leverage_enabled,
            max_leverage=self.max_leverage,
        )
        unknown_view_tickers = sorted({asset.ticker for view in self.bl_views for asset in view.assets} - ticker_set)
        if unknown_view_tickers:
            raise ValueError(f"bl_views reference tickers not present in tickers: {unknown_view_tickers[:5]}")
        return self


@router.post("/api/backtest")
async def backtest(request: Request):
    try:
        body = await request.json()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {e}")
    try:
        req = BacktestRequest(**body)
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Validation error: {e}")

    active_weights = [weight for weight in req.weights if weight.weight > 0.0]
    tickers = list(dict.fromkeys(w.ticker for w in active_weights))
    all_tickers = list(tickers)
    if req.compare_spy and "SPY" not in all_tickers:
        all_tickers.append("SPY")

    provider = await run_in_threadpool(market_plugins.market_provider, req.data_source)

    def generate():
        t_start = time.time()
        snapshot_handle = None
        try:
            source_data_dir = runtime.get_data_dir()
            for msg in market_access._download_with_progress(
                all_tickers,
                source_data_dir,
                req.data_source,
                provider,
                workflow="backtest",
                denomination=req.denomination,
            ):
                yield json.dumps(msg, allow_nan=False) + "\n"

            market_access._prepare_strategy_denomination_data(source_data_dir, req.denomination, "backtest")
            snapshot_handle = tempfile.TemporaryDirectory(prefix="meridian-strategy-backtest-")
            snapshot_data_dir = snapshot_handle.name
            strategy_provenance._copy_strategy_data_artifacts(
                source_data_dir,
                snapshot_data_dir,
                all_tickers,
                req.data_source,
                req.denomination,
                workflow="backtest",
                provider=provider,
            )
            provenance = strategy_provenance._strategy_provenance(
                "backtest",
                req,
                all_tickers,
                {"monte_carlo": req.mc_seed},
                effective_tickers=tickers,
                data_dir=snapshot_data_dir,
            )
            cfg = BacktestConfig(
                initial_amount=req.initial_amount,
                weights=[TickerWeight(ticker=w.ticker, weight=w.weight) for w in active_weights],
                start_year=req.start_year,
                end_year=req.end_year,
                rebalance=req.rebalance,
                cashflow_mode=req.cashflow.mode,
                cashflow_monthly=req.cashflow.monthly_amount,
                cashflow_inflate=req.cashflow.inflation_adjust,
                compare_spy=req.compare_spy,
                compare_equal=req.compare_equal,
                risk_free_rate=req.risk_free_rate,
                monte_carlo=req.monte_carlo,
                n_mc_simulations=req.n_mc_simulations,
                mc_simulation_years=req.mc_simulation_years,
                mc_block_min=req.mc_block_min,
                mc_block_max=req.mc_block_max,
                mc_seed=req.mc_seed,
                leverage_enabled=req.leverage_enabled,
                max_leverage=req.max_leverage,
                borrow_rate=req.borrow_rate,
                maintenance_margin=req.maintenance_margin,
                margin_call_action=req.margin_call_action,
                rebalance_spread_pct=req.rebalance_spread_pct,
                transaction_cost_fixed=req.transaction_cost_fixed,
                rebalance_threshold=req.rebalance_threshold,
                intra_month_proxy=req.intra_month_proxy,
                intra_month_multiplier=req.intra_month_multiplier,
                rate_stress=req.rate_stress,
                rolling_windows=list(req.rolling_windows),
                denomination=req.denomination,
            )
            engine = BacktestEngine(snapshot_data_dir, data_source=req.data_source, provider=provider)
            results = None
            for msg in engine.run(cfg):
                if msg.get("type") == "progress":
                    yield json.dumps(msg, allow_nan=False) + "\n"
                elif msg.get("type") == "result":
                    results = msg["data"]
            if results is None:
                raise RuntimeError("Backtest engine completed without a result")
            results["elapsed_seconds"] = round(time.time() - t_start, 2)
            results["provenance"] = provenance
            yield json.dumps({"type": "done", "data": results}, allow_nan=False) + "\n"
        except _backtest.BacktestInputError as exc:
            logger.info("Backtest request cannot be evaluated: %s", exc)
            yield json.dumps({"type": "error", "detail": str(exc)}, allow_nan=False) + "\n"
        except Exception as exc:
            yield json.dumps(_strategy_unexpected_error_frame("Backtest", exc), allow_nan=False) + "\n"
        finally:
            if snapshot_handle is not None:
                snapshot_handle.cleanup()

    return StreamingResponse(generate(), media_type="application/x-ndjson")


@router.post("/api/optimize")
async def optimize(request: Request):
    try:
        body = await request.json()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {e}")
    try:
        req = OptimizeRequest(**body)
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Validation error: {e}")

    unique_tickers = list(dict.fromkeys(req.tickers))
    all_tickers = list(unique_tickers)
    if req.compare_spy and "SPY" not in all_tickers:
        all_tickers.append("SPY")

    provider = await run_in_threadpool(market_plugins.market_provider, req.data_source)

    def generate():
        t_start = time.time()
        snapshot_handle = None
        optimizer_module = None
        try:
            from server.features.strategy import optimizer as optimizer_module

            source_data_dir = runtime.get_data_dir()
            for msg in market_access._download_with_progress(
                all_tickers,
                source_data_dir,
                req.data_source,
                provider,
                workflow="optimize",
                denomination=req.denomination,
            ):
                yield json.dumps(msg, allow_nan=False) + "\n"

            market_access._prepare_strategy_denomination_data(source_data_dir, req.denomination, "optimize")
            snapshot_handle = tempfile.TemporaryDirectory(prefix="meridian-strategy-optimize-")
            snapshot_data_dir = snapshot_handle.name
            strategy_provenance._copy_strategy_data_artifacts(
                source_data_dir,
                snapshot_data_dir,
                all_tickers,
                req.data_source,
                req.denomination,
                workflow="optimize",
                provider=provider,
            )
            provenance = strategy_provenance._strategy_provenance(
                "optimize",
                req,
                all_tickers,
                {
                    "bootstrap": req.random_seed,
                    "projection": strategy_projection_seed(req.random_seed),
                },
                effective_tickers=unique_tickers,
                data_dir=snapshot_data_dir,
            )
            cfg = optimizer_module.OptimizerConfig(
                tickers=unique_tickers,
                constraints=[
                    optimizer_module.AssetConstraint(ticker=c.ticker, min_weight=c.min_weight, max_weight=c.max_weight)
                    for c in req.constraints
                ],
                groups=[
                    optimizer_module.AssetGroup(
                        name=g.name,
                        tickers=g.tickers,
                        budget=g.budget,
                        min_weight=g.min_weight,
                        max_weight=g.max_weight,
                    )
                    for g in req.groups
                ],
                objective=req.objective,
                cvar_alpha=req.cvar_alpha,
                hrp_kappa=req.hrp_kappa,
                risk_free_rate=req.risk_free_rate,
                n_bootstrap=req.n_bootstrap,
                block_min=req.block_min,
                block_max=req.block_max,
                random_seed=req.random_seed,
                initial_amount=req.initial_amount,
                rebalance=req.rebalance,
                start_year=req.start_year,
                end_year=req.end_year,
                compare_spy=req.compare_spy,
                compare_equal=req.compare_equal,
                projection_years=req.projection_years,
                n_projections=req.n_projections,
                leverage_enabled=req.leverage_enabled,
                max_leverage=req.max_leverage,
                borrow_rate=req.borrow_rate,
                maintenance_margin=req.maintenance_margin,
                margin_call_action=req.margin_call_action,
                rebalance_spread_pct=req.rebalance_spread_pct,
                transaction_cost_fixed=req.transaction_cost_fixed,
                rebalance_threshold=req.rebalance_threshold,
                intra_month_proxy=req.intra_month_proxy,
                intra_month_multiplier=req.intra_month_multiplier,
                rate_stress=req.rate_stress,
                rolling_windows=list(req.rolling_windows),
                denomination=req.denomination,
                bl_views=[
                    optimizer_module.BLView(
                        assets=[(a.ticker, a.weight) for a in v.assets],
                        q=v.q,
                        confidence=v.confidence,
                    )
                    for v in req.bl_views
                ],
                bl_tau=req.bl_tau,
                bl_risk_aversion=req.bl_risk_aversion,
            )
            optimizer_cls = PortfolioOptimizer or optimizer_module.PortfolioOptimizer
            opt = optimizer_cls(snapshot_data_dir, data_source=req.data_source, provider=provider)
            results = None
            for msg in opt.run(cfg):
                if msg.get("type") == "progress":
                    yield json.dumps(msg, allow_nan=False) + "\n"
                elif msg.get("type") == "result":
                    results = msg["data"]
            if results is None:
                raise RuntimeError("Optimizer completed without a result")
            results["elapsed_seconds"] = round(time.time() - t_start, 2)
            results["provenance"] = provenance
            yield json.dumps({"type": "done", "data": results}, allow_nan=False) + "\n"
        except _backtest.BacktestInputError as exc:
            logger.info("Optimization request cannot be evaluated: %s", exc)
            yield json.dumps({"type": "error", "detail": str(exc)}, allow_nan=False) + "\n"
        except Exception as exc:
            if optimizer_module is not None and isinstance(exc, optimizer_module.OptimizerInputError):
                logger.info("Optimization request cannot be evaluated: %s", exc)
                yield json.dumps({"type": "error", "detail": str(exc)}, allow_nan=False) + "\n"
            else:
                yield json.dumps(_strategy_unexpected_error_frame("Optimization", exc), allow_nan=False) + "\n"
        finally:
            if snapshot_handle is not None:
                snapshot_handle.cleanup()

    return StreamingResponse(generate(), media_type="application/x-ndjson")


class ClusterRequest(StrategyRequestModel):
    categories: list[Annotated[str, Field(min_length=1, max_length=100)]] = Field(default_factory=list)
    representative_method: Literal["correlation", "most_traded"] = "most_traded"
    min_history_years: int = Field(default=10, strict=True, ge=1, le=30)
    linkage_method: str = "ward"
    n_clusters: int = Field(default=0, strict=True, ge=0, le=30)
    max_clusters: int = Field(default=15, strict=True, ge=2, le=30)
    stability_bootstrap: int = Field(default=2000, strict=True, ge=0, le=10000)
    block_min: int = Field(default=6, strict=True, ge=1, le=60)
    block_max: int = Field(default=24, strict=True, ge=1, le=120)
    random_seed: int = Field(default=42, strict=True, ge=0, le=4_294_967_295)
    data_source: str = "yfinance"
    denomination: Literal["USD", "EUR"] = "USD"

    @field_validator("linkage_method")
    @classmethod
    def validate_linkage(cls, v):
        if v not in {"ward", "complete", "average", "single"}:
            raise ValueError("linkage_method must be ward, complete, average, or single")
        return v

    @field_validator("data_source")
    @classmethod
    def validate_data_source(cls, v: str) -> str:
        return data_source_rules._validate_data_source_value(v)

    @field_validator("categories")
    @classmethod
    def validate_categories(cls, v: list[str]) -> list[str]:
        from server.features.strategy.clustering import ETF_UNIVERSE

        if len(v) > len(ETF_UNIVERSE):
            raise ValueError(f"categories must contain at most {len(ETF_UNIVERSE)} entries")
        unknown = [cat for cat in v if cat not in ETF_UNIVERSE]
        if unknown:
            raise ValueError(f"categories contains unknown entries: {unknown[:5]}")
        return v

    @model_validator(mode="after")
    def validate_cluster_contract(self) -> "ClusterRequest":
        if self.block_min > self.block_max:
            raise ValueError(f"block_min ({self.block_min}) must be <= block_max ({self.block_max})")
        return self


@router.get("/api/etf-universe")
def get_etf_universe():
    from server.features.strategy.clustering import ETF_UNIVERSE

    return JSONResponse(content={"categories": ETF_UNIVERSE})


@router.post("/api/cluster")
async def cluster_universe(request: Request):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot, with_trading_representatives

    try:
        body = await request.json()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {e}")
    try:
        req = ClusterRequest(**body)
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Validation error: {e}")

    cfg = ClusterConfig(
        categories=req.categories,
        min_history_years=req.min_history_years,
        linkage_method=req.linkage_method,
        n_clusters=req.n_clusters,
        max_clusters=req.max_clusters,
        stability_bootstrap=req.stability_bootstrap,
        block_min=req.block_min,
        block_max=req.block_max,
        denomination=req.denomination,
        random_seed=req.random_seed,
    )
    provider = await run_in_threadpool(market_plugins.market_provider, req.data_source)
    request_data_dir = runtime.get_data_dir()
    clusterer = UniverseClusterer(request_data_dir, data_source=req.data_source, provider=provider)

    def generate():
        snapshot_handle = None
        try:
            provenance = None
            terminal = None
            for msg in clusterer.run_streaming(cfg):
                if terminal is not None:
                    raise RuntimeError("Explore engine emitted a message after its terminal frame")
                if msg.get("type") == "progress" and msg.get("phase") == "filtering":
                    yield json.dumps(msg, allow_nan=False) + "\n"
                    outcome = clusterer._stream_download_outcome
                    if outcome is None:
                        raise RuntimeError("Explore downloader outcome was not captured before snapshotting")
                    result_tickers_tuple, successful_tickers, failed_tickers = outcome
                    result_tickers = list(result_tickers_tuple)
                    if successful_tickers & failed_tickers or successful_tickers | failed_tickers != set(
                        result_tickers
                    ):
                        raise RuntimeError("Explore downloader returned an inconsistent success/failure partition")
                    source_data_dir = runtime.get_data_dir()
                    market_access._prepare_strategy_denomination_data(source_data_dir, req.denomination, "explore")
                    snapshot_handle = tempfile.TemporaryDirectory(prefix="meridian-strategy-explore-")
                    snapshot_data_dir = snapshot_handle.name
                    strategy_provenance._copy_strategy_data_artifacts(
                        source_data_dir,
                        snapshot_data_dir,
                        result_tickers,
                        req.data_source,
                        req.denomination,
                        workflow="explore",
                        allow_missing_tickers=failed_tickers,
                        provider=provider,
                    )
                    provenance = strategy_provenance._strategy_provenance(
                        "explore",
                        req,
                        result_tickers,
                        {
                            "hierarchy_bootstrap": (req.random_seed + 1) % (2**32),
                            "stability": (req.random_seed + 1) % (2**32),
                        },
                        data_dir=snapshot_data_dir,
                    )
                    clusterer.data_dir = snapshot_data_dir
                    continue
                if msg.get("type") == "done":
                    if not isinstance(msg.get("data"), dict):
                        raise RuntimeError("Explore engine emitted a malformed terminal frame")
                    if provenance is None:
                        raise RuntimeError("Explore data provenance was not captured before computation")
                    activity = trading_activity_snapshot(
                        snapshot_data_dir,
                        msg["data"]["tickers_original_order"],
                        req.data_source,
                        msg["data"]["history_end"],
                    )
                    msg["data"] = with_trading_representatives(msg["data"], activity, req.representative_method)
                    provenance["representative_volume"] = {
                        "provider": activity["provider"],
                        "metric": activity["method"],
                        "sha256": strategy_provenance._canonical_sha256(activity),
                    }
                    msg["data"]["provenance"] = provenance
                    terminal = msg
                    continue
                yield json.dumps(msg, allow_nan=False) + "\n"
            if terminal is None:
                raise RuntimeError("Explore engine completed without a terminal frame")
            yield json.dumps(terminal, allow_nan=False) + "\n"
        except _clustering.ClusterInputError as exc:
            logger.info("Explore request cannot be evaluated: %s", exc)
            yield json.dumps({"type": "error", "detail": str(exc)}, allow_nan=False) + "\n"
        except Exception as exc:
            yield json.dumps(_strategy_unexpected_error_frame("Clustering", exc), allow_nan=False) + "\n"
        finally:
            if snapshot_handle is not None:
                snapshot_handle.cleanup()

    return StreamingResponse(generate(), media_type="application/x-ndjson")


class ClusterFundAssetsRequest(StrategyRequestModel):
    tickers: list[Annotated[str, Field(pattern=r"^[A-Z0-9][A-Z0-9.-]{0,19}$")]] = Field(min_length=1, max_length=250)

    @field_validator("tickers")
    @classmethod
    def unique_tickers(cls, values: list[str]) -> list[str]:
        if len(set(values)) != len(values):
            raise ValueError("ETF tickers must be unique")
        return values


@router.post("/api/cluster/fund-assets")
def cluster_fund_assets(request: ClusterFundAssetsRequest):
    raise HTTPException(status_code=410, detail="ETF AUM lookup was retired. Reload to use Most traded.")
