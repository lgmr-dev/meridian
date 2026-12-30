import asyncio
import json
import logging
import math
import re as _re
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from numbers import Integral, Real
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, ValidationInfo, field_validator, model_validator

from server.features.retirement.realestate import (
    COUNTRY_PRESETS,
    ClosingCosts,
    MortgageConfig,
    OngoingCosts,
    RealEstateConfig,
    RealEstateEngine,
    RentalIncomeTax,
    SweepConfig,
    TaxOnSale,
    fetch_mortgage_rate,
    positive_money_exceeds,
    real_estate_price_grid,
    real_estate_upfront_cash,
)
from server.platform import config_store, runtime, ticker_rules, worker_tasks
from server.platform import data_source as data_source_rules
from server.platform import errors as api_errors
from server.platform.config_store import ConfigStoreError
from server.platform.lazy import _LazyCallable, _LazyModule
from server.platform.market_data import access as market_access
from server.platform.market_data.provider import MarketDataFault
from server.plugins import market as market_plugins

logger = logging.getLogger(__name__)

router = APIRouter()


def _load_engine():
    from server.features.retirement import engine

    return engine


_engine = _LazyModule(_load_engine)
CashFlowPhase = _LazyCallable(_engine, "CashFlowPhase")
GlidePathConfig = _LazyCallable(_engine, "GlidePathConfig")
GoalRetirement = _LazyCallable(_engine, "GoalRetirement")
GoalSavings = _LazyCallable(_engine, "GoalSavings")
GuardrailConfig = _LazyCallable(_engine, "GuardrailConfig")
MonteCarloEngine = _LazyCallable(_engine, "MonteCarloEngine")
SimulationConfig = _LazyCallable(_engine, "SimulationConfig")
TaxConfig = _LazyCallable(_engine, "TaxConfig")
TickerWeight = _LazyCallable(_engine, "TickerWeight")


def _validate_weight_list(weights: list["TickerWeightModel"], field_name: str) -> list["TickerWeightModel"]:
    ticker_rules._reject_duplicate_tickers([w.ticker for w in weights], field_name)
    total = sum(w.weight for w in weights)
    tolerance = _engine.WEIGHT_SUM_TOLERANCE
    if not math.isclose(total, 1.0, rel_tol=0.0, abs_tol=tolerance):
        raise ValueError(f"{field_name} weights must sum to 1.0 ± {tolerance:g}; got {total:.12g}")
    return weights


MilestoneValue = Annotated[int, Field(strict=True, ge=0, le=1_000_000_000_000)]


class RetirementRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class TickerWeightModel(RetirementRequestModel):
    ticker: str = Field(min_length=1, max_length=ticker_rules._MAX_TICKER_LENGTH)
    weight: float = Field(strict=True, ge=0.0, le=1.0, allow_inf_nan=False)

    @field_validator("ticker")
    @classmethod
    def validate_ticker(cls, v: str) -> str:
        return ticker_rules._validate_tickers_regex([v], canonicalize=True)[0]


class TaxConfigModel(RetirementRequestModel):
    capital_gains_rate: float = Field(default=0.26375, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    dividend_rate: float = Field(default=0.26375, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    dividend_yield_estimate: float = Field(default=0.02, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    withdrawal_gain_fraction: float = Field(default=0.85, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_effective_withdrawal_tax(self) -> "TaxConfigModel":
        effective_tax = self.capital_gains_rate * self.withdrawal_gain_fraction
        if effective_tax >= 0.99:
            raise ValueError(
                "capital_gains_rate × withdrawal_gain_fraction must be < 0.99 "
                f"for fixed_real after-tax withdrawals; got {effective_tax:.4f}"
            )
        return self


class GlidePathModel(RetirementRequestModel):
    start_weights: list[TickerWeightModel] = Field(min_length=1, max_length=50)
    end_weights: list[TickerWeightModel] = Field(min_length=1, max_length=50)
    glide_years: int = Field(default=0, strict=True, ge=0, le=200)

    @field_validator("start_weights")
    @classmethod
    def validate_start_weights(cls, v: list[TickerWeightModel]) -> list[TickerWeightModel]:
        return _validate_weight_list(v, "glide.start_weights")

    @field_validator("end_weights")
    @classmethod
    def validate_end_weights(cls, v: list[TickerWeightModel]) -> list[TickerWeightModel]:
        return _validate_weight_list(v, "glide.end_weights")


class GoalSavingsModel(RetirementRequestModel):
    monthly_contribution: float = Field(default=1500.0, strict=True, ge=0.0, le=1e9, allow_inf_nan=False)
    start_year: float = Field(default=0.0, strict=True, ge=0.0, le=200.0, allow_inf_nan=False)

    @field_validator("start_year")
    @classmethod
    def validate_start_month_grid(cls, v: float) -> float:
        _engine._phase_year_to_month(v, "savings.start_year")
        return v


class GuardrailConfigModel(RetirementRequestModel):
    initial_rate: float = Field(default=0.04, strict=True, gt=0.0, le=0.20, allow_inf_nan=False)
    upper_guard_pct: float = Field(default=0.20, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    lower_guard_pct: float = Field(default=0.20, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    cut_pct: float = Field(default=0.10, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    raise_pct: float = Field(default=0.10, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    no_cut_last_years: int = Field(default=10, strict=True, ge=0, le=100)


_VALID_WITHDRAWAL_METHODS = {"fixed_real", "pct_portfolio", "guyton_klinger"}


class GoalRetirementModel(RetirementRequestModel):
    withdrawal_method: str = "fixed_real"
    monthly_withdrawal: float = Field(default=5000.0, strict=True, ge=0.0, le=1e9, allow_inf_nan=False)
    withdrawal_rate: float = Field(default=0.04, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    start_year: float = Field(default=10.0, strict=True, ge=0.0, le=200.0, allow_inf_nan=False)
    guardrails: GuardrailConfigModel | None = None

    @field_validator("withdrawal_method")
    @classmethod
    def validate_method(cls, v: str) -> str:
        if v not in _VALID_WITHDRAWAL_METHODS:
            raise ValueError(f"withdrawal_method must be one of {sorted(_VALID_WITHDRAWAL_METHODS)}")
        return v

    @field_validator("start_year")
    @classmethod
    def validate_start_month_grid(cls, v: float) -> float:
        _engine._phase_year_to_month(v, "retirement.start_year")
        return v

    @model_validator(mode="after")
    def validate_gk_requires_guardrails(self) -> "GoalRetirementModel":
        if self.withdrawal_method == "guyton_klinger" and self.guardrails is None:
            raise ValueError(
                "withdrawal_method='guyton_klinger' requires a guardrails config (initial_rate, upper_guard_pct, ...)."
            )
        return self


class CashFlowPhaseModel(RetirementRequestModel):
    name: str = Field(default="", max_length=100)
    start_year: float = Field(default=0.0, strict=True, ge=0.0, le=200.0, allow_inf_nan=False)
    end_year: float | None = Field(default=None, strict=True, ge=0.0, le=200.0, allow_inf_nan=False)
    monthly_contribution: float = Field(default=0.0, strict=True, ge=0.0, le=1e9, allow_inf_nan=False)
    monthly_withdrawal: float = Field(default=0.0, strict=True, ge=0.0, le=1e9, allow_inf_nan=False)
    withdrawal_method: str = "fixed_real"
    withdrawal_rate: float = Field(default=0.04, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    guardrails: GuardrailConfigModel | None = None
    portfolio_weights: list[TickerWeightModel] | None = Field(default=None, min_length=1, max_length=50)

    @field_validator("withdrawal_method")
    @classmethod
    def validate_method(cls, v: str) -> str:
        if v not in _VALID_WITHDRAWAL_METHODS:
            raise ValueError(f"withdrawal_method must be one of {sorted(_VALID_WITHDRAWAL_METHODS)}")
        return v

    @field_validator("start_year")
    @classmethod
    def validate_start_month_grid(cls, v: float) -> float:
        _engine._phase_year_to_month(v, "phase.start_year")
        return v

    @field_validator("end_year")
    @classmethod
    def validate_end_month_grid(cls, v: float | None) -> float | None:
        if v is not None:
            _engine._phase_year_to_month(v, "phase.end_year")
        return v

    @field_validator("portfolio_weights")
    @classmethod
    def validate_portfolio_weights(cls, v: list[TickerWeightModel] | None) -> list[TickerWeightModel] | None:
        if v is None:
            return v
        return _validate_weight_list(v, "phase.portfolio_weights")

    @model_validator(mode="after")
    def validate_phase_contract(self) -> "CashFlowPhaseModel":
        if self.withdrawal_method == "guyton_klinger" and self.guardrails is None:
            raise ValueError("Phase with withdrawal_method='guyton_klinger' requires a guardrails config.")
        if self.end_year is not None and self.end_year <= self.start_year:
            raise ValueError("CashFlowPhaseModel.end_year must be greater than start_year")
        return self


class SimulationRequest(RetirementRequestModel):
    tickers: list[str] = Field(min_length=1, max_length=50)
    initial_wealth: float = Field(default=600_000.0, strict=True, ge=0.0, le=1e12, allow_inf_nan=False)
    simulation_years: int = Field(default=40, strict=True, ge=1, le=200)
    display_years: int = Field(default=40, strict=True, ge=1, le=200)
    n_simulations: int = Field(default=2000, strict=True, ge=1, le=20_000)
    block_min_months: int = Field(default=6, strict=True, ge=1, le=120)
    block_max_months: int = Field(default=24, strict=True, ge=1, le=120)
    glide: GlidePathModel
    savings: GoalSavingsModel = Field(default_factory=GoalSavingsModel)
    retirement: GoalRetirementModel = Field(default_factory=GoalRetirementModel)
    tax: TaxConfigModel = Field(default_factory=TaxConfigModel)
    order_cost: float = Field(default=25.0, strict=True, ge=0.0, le=1e6, allow_inf_nan=False)
    order_cost_pct: float = Field(default=0.0002, strict=True, ge=0.0, le=0.10, allow_inf_nan=False)
    milestones_equity: list[MilestoneValue] = Field(
        default_factory=lambda: [500_000, 1_000_000, 2_000_000, 5_000_000],
        max_length=100,
    )
    milestones_withdrawal: list[MilestoneValue] = Field(
        default_factory=lambda: [3000, 5000, 7500, 10000],
        max_length=100,
    )
    withdrawal_multiplier: float = Field(default=360.0, strict=True, gt=0.0, le=1200.0, allow_inf_nan=False)
    data_source: str = "yfinance"
    denomination: Literal["USD", "EUR"] = "USD"
    seed: int | None = Field(default=42, strict=True, ge=0, le=2**32 - 1)
    request_id: str | None = Field(default=None, min_length=1, max_length=128)
    phases: list[CashFlowPhaseModel] = Field(default_factory=list, max_length=100)

    @field_validator("tickers")
    @classmethod
    def validate_tickers(cls, v: list[str]) -> list[str]:
        cleaned = ticker_rules._validate_tickers_regex(v, canonicalize=True)
        ticker_rules._reject_duplicate_tickers(cleaned, "tickers")
        return cleaned

    @field_validator("data_source")
    @classmethod
    def validate_data_source(cls, v: str) -> str:
        return data_source_rules._validate_data_source_value(v)

    @field_validator("milestones_equity", "milestones_withdrawal")
    @classmethod
    def validate_unique_milestone_targets(cls, v: list[int], info: ValidationInfo) -> list[int]:
        if len(v) != len(set(v)):
            raise ValueError(f"{info.field_name} must contain unique whole-unit targets")
        return sorted(v)

    @model_validator(mode="after")
    def validate_block_ordering(self) -> "SimulationRequest":
        if self.block_min_months > self.block_max_months:
            raise ValueError(
                f"block_min_months ({self.block_min_months}) must be <= block_max_months ({self.block_max_months})"
            )
        if "display_years" not in self.model_fields_set:
            self.display_years = min(self.display_years, self.simulation_years)
        if self.display_years > self.simulation_years:
            raise ValueError(
                f"display_years ({self.display_years}) must be <= simulation_years ({self.simulation_years})"
            )
        max_float_cells = 2_000_000_000 // 8
        requested_cells = self.n_simulations * self.simulation_years * 12 * len(self.tickers)
        if requested_cells > max_float_cells:
            raise ValueError(
                "simulation request exceeds memory budget: "
                f"n_simulations × months × tickers = {requested_cells:,} > {max_float_cells:,}"
            )
        if not self.phases:
            savings_month = _engine._phase_year_to_month(self.savings.start_year, "savings.start_year")
            retirement_month = _engine._phase_year_to_month(self.retirement.start_year, "retirement.start_year")
            if savings_month > retirement_month:
                raise ValueError("savings.start_year must be <= retirement.start_year in the legacy two-phase plan")
        if self.phases:
            total_months = self.simulation_years * 12
            sorted_phases = sorted(self.phases, key=lambda p: p.start_year)
            previous_end: int | None = None
            for index, phase in enumerate(sorted_phases):
                start_month = _engine._phase_year_to_month(phase.start_year, f"phase {phase.name!r} start_year")
                end_month = (
                    _engine._phase_year_to_month(phase.end_year, f"phase {phase.name!r} end_year")
                    if phase.end_year is not None
                    else None
                )
                if start_month >= total_months:
                    raise ValueError(
                        f"phase {phase.name!r} starts at year {phase.start_year}, "
                        f"outside simulation_years={self.simulation_years}"
                    )
                if index > 0 and (previous_end is None or start_month < previous_end):
                    raise ValueError("cash-flow phases must not overlap on the converted month grid")
                previous_end = end_month
            self.phases = sorted_phases
        return self


_RETIREMENT_RESULT_SCHEMA_VERSION = 6


def _canonical_simulation_request(req: SimulationRequest) -> dict[str, Any]:
    return req.model_dump(mode="json", exclude={"request_id"})


class _SimulationAbandoned(RuntimeError):
    pass


class _SimulationPipelineError(RuntimeError):
    def __init__(self, stage: str) -> None:
        super().__init__(stage)
        self.stage = stage


def _build_simulation_config(req: SimulationRequest) -> Any:
    glide_cfg = GlidePathConfig(
        start_weights=[TickerWeight(ticker=tw.ticker, weight=tw.weight) for tw in req.glide.start_weights],
        end_weights=[TickerWeight(ticker=tw.ticker, weight=tw.weight) for tw in req.glide.end_weights],
        glide_years=req.glide.glide_years,
    )

    return SimulationConfig(
        initial_wealth=req.initial_wealth,
        simulation_years=req.simulation_years,
        display_years=req.display_years,
        n_simulations=req.n_simulations,
        block_min_months=req.block_min_months,
        block_max_months=req.block_max_months,
        glide=glide_cfg,
        savings=GoalSavings(
            monthly_contribution=req.savings.monthly_contribution,
            start_year=req.savings.start_year,
        ),
        retirement=GoalRetirement(
            withdrawal_method=req.retirement.withdrawal_method,
            monthly_withdrawal=req.retirement.monthly_withdrawal,
            withdrawal_rate=req.retirement.withdrawal_rate,
            start_year=req.retirement.start_year,
            guardrails=GuardrailConfig(**req.retirement.guardrails.model_dump())
            if req.retirement.guardrails is not None
            else None,
        ),
        tax=TaxConfig(
            capital_gains_rate=req.tax.capital_gains_rate,
            dividend_rate=req.tax.dividend_rate,
            dividend_yield_estimate=req.tax.dividend_yield_estimate,
            withdrawal_gain_fraction=req.tax.withdrawal_gain_fraction,
        ),
        denomination=req.denomination,
        order_cost=req.order_cost,
        order_cost_pct=req.order_cost_pct,
        milestones_equity=req.milestones_equity,
        milestones_withdrawal=req.milestones_withdrawal,
        withdrawal_multiplier=req.withdrawal_multiplier,
        phases=[
            CashFlowPhase(
                name=p.name,
                start_year=p.start_year,
                end_year=p.end_year,
                monthly_contribution=p.monthly_contribution,
                monthly_withdrawal=p.monthly_withdrawal,
                withdrawal_method=p.withdrawal_method,
                withdrawal_rate=p.withdrawal_rate,
                guardrails=GuardrailConfig(**p.guardrails.model_dump()) if p.guardrails is not None else None,
                portfolio_weights=[TickerWeight(tw.ticker, tw.weight) for tw in p.portfolio_weights]
                if p.portfolio_weights
                else None,
            )
            for p in req.phases
        ],
    )


def _require_finite_simulation_result(result: dict[str, Any]) -> None:
    pending: list[Any] = [result]
    while pending:
        value = pending.pop()
        if isinstance(value, Real) and not isinstance(value, Integral):
            if not math.isfinite(value):
                raise ValueError("simulation result contains a non-finite number")
        elif isinstance(value, dict):
            pending.extend(value.values())
        elif isinstance(value, (list, tuple)):
            pending.extend(value)


def _run_simulation_pipeline(req: SimulationRequest, cancelled: threading.Event) -> dict[str, Any]:
    def cancel_check() -> None:
        if cancelled.is_set():
            raise _SimulationAbandoned("simulation request was abandoned")

    data_dir = runtime.get_data_dir()
    cancel_check()
    provider = market_plugins.market_provider(req.data_source)
    try:
        for ticker in req.tickers:
            cancel_check()
            market_access.download_ticker(ticker, data_dir, data_source=req.data_source, provider=provider)
        if req.denomination == "USD":
            cancel_check()
            market_access.download_cpi(data_dir)
    except (_SimulationAbandoned, MarketDataFault):
        raise
    except Exception as exc:
        logger.warning("Retirement data download failed: %s", type(exc).__name__)
        raise _SimulationPipelineError("download") from exc

    cancel_check()
    try:
        engine = MonteCarloEngine(data_dir, data_source=req.data_source)
        engine.load(req.tickers, req.denomination)
    except Exception as exc:
        logger.warning("Retirement data load failed: %s", type(exc).__name__)
        raise _SimulationPipelineError("load") from exc

    cancel_check()
    try:
        result = engine.run(_build_simulation_config(req), seed=req.seed, cancel_check=cancel_check)
        _require_finite_simulation_result(result)
    except _SimulationAbandoned:
        raise
    except ValueError as exc:
        logger.warning("Retirement simulation input/data validation failed: %s", type(exc).__name__)
        raise _SimulationPipelineError("simulation") from exc
    cancel_check()
    return result


@router.post("/api/simulate")
async def simulate(request: Request) -> JSONResponse:
    t_start = time.time()
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON request body")

    try:
        req = SimulationRequest.model_validate(body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=f"Validation error: {exc}")

    try:
        results = await worker_tasks._await_cooperative_worker(
            request,
            _run_simulation_pipeline,
            _SimulationAbandoned,
            "simulation",
            req,
        )
    except _SimulationAbandoned:
        raise asyncio.CancelledError
    except _SimulationPipelineError as exc:
        if exc.stage == "download":
            raise HTTPException(
                status_code=502,
                detail="Required market data could not be downloaded. Check the selected provider and connection, then retry.",
            )
        if exc.stage == "load":
            raise HTTPException(
                status_code=400,
                detail="Required simulation data could not be loaded safely. Refresh the selected market data, then retry.",
            )
        raise HTTPException(
            status_code=400,
            detail="Simulation input or cached data is invalid. Review the portfolio and phase settings, then retry.",
        )
    except MarketDataFault as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail="Required market data could not be downloaded. Check the selected provider and connection, then retry.",
        ) from exc
    except HTTPException:
        raise
    except Exception:
        api_errors._raise_internal_error("Simulation")
    results["elapsed_seconds"] = round(time.time() - t_start, 2)
    results["schema_version"] = _RETIREMENT_RESULT_SCHEMA_VERSION
    results["simulation_months"] = req.simulation_years * 12
    results["request_identity"] = _canonical_simulation_request(req)
    if req.request_id is not None:
        results["request_id"] = req.request_id
    return JSONResponse(content=results)


def _scenarios_path() -> Path:
    return Path(runtime.get_data_dir()) / "configs" / "scenarios.json"


_SCENARIO_ID_RE = _re.compile(r"^sc-(?:[0-9]{1,20}|[0-9a-f]{32})$")


class ScenarioStoreError(RuntimeError):
    pass


class ScenarioStoreReadError(ScenarioStoreError):
    pass


class ScenarioStoreWriteError(ScenarioStoreError):
    pass


def _scenario_config_denomination(config: dict[str, Any]) -> Literal["USD", "EUR"]:
    if "denomination" not in config:
        return "USD"
    denomination = config["denomination"]
    if denomination not in ("USD", "EUR") or not isinstance(denomination, str):
        raise ValueError("config.denomination must be either 'USD' or 'EUR'")
    return denomination


def _validate_scenario_json(value: Any, label: str) -> Any:
    nodes = 0

    def visit(item: Any, depth: int) -> None:
        nonlocal nodes
        nodes += 1
        if nodes > 20_000:
            raise ValueError(f"{label} contains too many values")
        if depth > 12:
            raise ValueError(f"{label} exceeds the maximum nesting depth")
        if item is None or isinstance(item, bool):
            return
        if isinstance(item, int):
            if abs(item) > 10**15:
                raise ValueError(f"{label} contains an out-of-range integer")
            return
        if isinstance(item, float):
            if not math.isfinite(item) or abs(item) > 10**15:
                raise ValueError(f"{label} contains an out-of-range number")
            return
        if isinstance(item, str):
            if len(item) > 10_000:
                raise ValueError(f"{label} contains a string longer than 10000 characters")
            return
        if isinstance(item, list):
            if len(item) > 1_000:
                raise ValueError(f"{label} contains a list longer than 1000 items")
            for child in item:
                visit(child, depth + 1)
            return
        if isinstance(item, dict):
            if len(item) > 1_000:
                raise ValueError(f"{label} contains an object with more than 1000 keys")
            for key, child in item.items():
                if not isinstance(key, str) or len(key) > 200:
                    raise ValueError(f"{label} contains an invalid object key")
                visit(child, depth + 1)
            return
        raise ValueError(f"{label} must contain JSON values only")

    visit(value, 0)
    return value


class ScenarioCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    name: str = Field(default="Untitled", min_length=1, max_length=120)
    config: dict[str, Any] = Field(default_factory=dict, max_length=1_000)
    summary: dict[str, Any] = Field(default_factory=dict, max_length=500)
    data_source: Literal["yfinance", "sharadar"] | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("name must contain visible characters")
        return cleaned

    @field_validator("config", "summary")
    @classmethod
    def validate_json_fields(cls, value: dict[str, Any], info: ValidationInfo) -> dict[str, Any]:
        return _validate_scenario_json(value, info.field_name)

    @model_validator(mode="after")
    def validate_config_identity(self) -> "ScenarioCreateRequest":
        if self.data_source is None:
            legacy_source = self.config.get("dataSource", self.config.get("data_source"))
            if legacy_source is not None:
                self.data_source = data_source_rules._validate_data_source_value(legacy_source)
        _scenario_config_denomination(self.config)
        return self


class ScenarioUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    name: str = Field(min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("name must contain visible characters")
        return cleaned


class StoredScenarioModel(BaseModel):
    model_config = ConfigDict(extra="allow", strict=True)

    id: str = Field(min_length=4, max_length=35, pattern=_SCENARIO_ID_RE.pattern)
    name: str = Field(min_length=1, max_length=120)
    created: str | None = Field(default=None, max_length=64)
    config: dict[str, Any] = Field(default_factory=dict, max_length=1_000)
    summary: dict[str, Any] = Field(default_factory=dict, max_length=500)
    data_source: Literal["yfinance", "sharadar"] | None = None
    denomination: Literal["USD", "EUR"] | None = None

    @field_validator("config", "summary")
    @classmethod
    def validate_json_fields(cls, value: dict[str, Any], info: ValidationInfo) -> dict[str, Any]:
        return _validate_scenario_json(value, info.field_name)

    @model_validator(mode="after")
    def recover_legacy_identity(self) -> "StoredScenarioModel":
        if self.data_source is None:
            legacy_source = self.config.get("dataSource", self.config.get("data_source"))
            if legacy_source is not None:
                self.data_source = data_source_rules._validate_data_source_value(legacy_source)
        config_denomination = _scenario_config_denomination(self.config)
        if self.denomination is None:
            if "denomination" in self.model_fields_set:
                raise ValueError("denomination must be either 'USD' or 'EUR'")
            self.denomination = config_denomination
        elif self.denomination != config_denomination:
            raise ValueError("denomination must match config.denomination")
        return self


class ScenarioStoreModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    scenarios: list[StoredScenarioModel] = Field(max_length=1_000)

    @model_validator(mode="after")
    def require_unique_scenario_ids(self) -> "ScenarioStoreModel":
        ids = [scenario.id for scenario in self.scenarios]
        if len(ids) != len(set(ids)):
            raise ValueError("scenario ids must be unique")
        return self


def _load_scenarios(*, path: Path | None = None) -> list[dict[str, Any]]:
    p = path or _scenarios_path()
    if not p.exists():
        return []
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        store = ScenarioStoreModel.model_validate(raw)
    except (OSError, json.JSONDecodeError, ValidationError, ValueError, TypeError) as exc:
        raise ScenarioStoreReadError("scenario store could not be validated") from exc
    return [scenario.model_dump(mode="json") for scenario in store.scenarios]


def _save_scenarios(scenarios: list[dict[str, Any]], *, path: Path | None = None) -> None:
    try:
        store = ScenarioStoreModel.model_validate({"scenarios": scenarios})
    except (ValidationError, ValueError, TypeError) as exc:
        raise ScenarioStoreWriteError("refusing to persist an invalid scenario store") from exc
    p = path or _scenarios_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        p.parent.chmod(0o700)
        config_store._atomic_write_json(p, store.model_dump(mode="json"))
    except OSError as exc:
        raise ScenarioStoreWriteError("scenario store could not be written") from exc


@contextmanager
def _scenario_store_write_transaction():
    path = _scenarios_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        path.parent.chmod(0o700)
        with config_store._config_write_lock(path, "scenario-store"):
            scenarios = _load_scenarios(path=path)
            yield scenarios
            _save_scenarios(scenarios, path=path)
    except ConfigStoreError as exc:
        raise ScenarioStoreWriteError("scenario store transaction lock was unavailable") from exc
    except OSError as exc:
        raise ScenarioStoreWriteError("scenario store transaction could not be prepared") from exc


def _read_scenarios_for_api() -> list[dict[str, Any]]:
    try:
        return _load_scenarios()
    except ScenarioStoreError as exc:
        logger.error("Scenario store read rejected: %s", type(exc.__cause__).__name__)
        raise HTTPException(
            status_code=500,
            detail="Saved scenarios could not be read safely; the scenarios file was left unchanged.",
        )


@contextmanager
def _scenario_write_transaction_for_api():
    try:
        with _scenario_store_write_transaction() as scenarios:
            yield scenarios
    except ScenarioStoreReadError as exc:
        logger.error("Scenario store read rejected: %s", type(exc.__cause__).__name__)
        raise HTTPException(
            status_code=500,
            detail="Saved scenarios could not be read safely; the scenarios file was left unchanged.",
        )
    except ScenarioStoreError as exc:
        logger.error("Scenario store update failed: %s", type(exc.__cause__).__name__)
        raise HTTPException(
            status_code=500,
            detail="Saved scenarios could not be updated; no scenario changes were committed.",
        )


def _validated_scenario_id(scenario_id: str) -> str:
    if not _SCENARIO_ID_RE.fullmatch(scenario_id):
        raise HTTPException(status_code=422, detail="scenario_id has an invalid format")
    return scenario_id


@router.get("/api/scenarios")
async def list_scenarios() -> dict[str, Any]:
    scenarios = _read_scenarios_for_api()
    return {
        "scenarios": [
            {
                "id": s["id"],
                "name": s["name"],
                "created": s.get("created"),
                "summary": s.get("summary", {}),
                "data_source": s.get("data_source"),
                "denomination": s["denomination"],
            }
            for s in scenarios
        ]
    }


@router.post("/api/scenarios")
async def save_scenario(request: Request) -> dict[str, str]:
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON request body")
    try:
        req = ScenarioCreateRequest.model_validate(body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=f"Validation error: {exc}")
    config = req.config
    denomination = _scenario_config_denomination(config)
    data_source = req.data_source or config.get("dataSource") or config.get("data_source")
    if data_source is not None:
        data_source = data_source_rules._validate_data_source_value(data_source)
    with _scenario_write_transaction_for_api() as scenarios:
        existing_ids = {scenario["id"] for scenario in scenarios}
        scenario_id = f"sc-{uuid.uuid4().hex}"
        while scenario_id in existing_ids:
            scenario_id = f"sc-{uuid.uuid4().hex}"
        scenario = {
            "id": scenario_id,
            "name": req.name,
            "created": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "config": config,
            "summary": req.summary,
            "data_source": data_source,
            "denomination": denomination,
        }
        scenarios.append(scenario)
    return {"status": "ok", "id": scenario["id"]}


@router.delete("/api/scenarios/{scenario_id}")
async def delete_scenario(scenario_id: str) -> dict[str, str]:
    scenario_id = _validated_scenario_id(scenario_id)
    with _scenario_write_transaction_for_api() as scenarios:
        matching_index = next(
            (index for index, scenario in enumerate(scenarios) if scenario["id"] == scenario_id),
            None,
        )
        if matching_index is None:
            raise HTTPException(status_code=404, detail="Scenario not found")
        scenarios.pop(matching_index)
    return {"status": "ok"}


@router.patch("/api/scenarios/{scenario_id}")
async def update_scenario(scenario_id: str, req: ScenarioUpdateRequest) -> dict[str, str]:
    scenario_id = _validated_scenario_id(scenario_id)
    with _scenario_write_transaction_for_api() as scenarios:
        for scenario in scenarios:
            if scenario["id"] == scenario_id:
                scenario["name"] = req.name
                break
        else:
            raise HTTPException(status_code=404, detail="Scenario not found")
    return {"status": "ok", "id": scenario_id, "name": req.name}


@router.get("/api/scenarios/{scenario_id}")
async def get_scenario(scenario_id: str) -> dict[str, Any]:
    scenario_id = _validated_scenario_id(scenario_id)
    scenarios = _read_scenarios_for_api()
    for s in scenarios:
        if s["id"] == scenario_id:
            return s
    raise HTTPException(status_code=404, detail="Scenario not found")


class RealEstateRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class REMortgageModel(RealEstateRequestModel):
    type: Literal["annuity", "german_annuitat", "sac", "price"] = "annuity"
    annual_rate: float = Field(default=0.035, strict=True, ge=0.0, le=0.5, allow_inf_nan=False)
    term_years: int = Field(default=30, strict=True, ge=1, le=100)
    down_payment_pct: float = Field(default=0.20, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    initial_tilgung_pct: float = Field(default=0.02, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    sondertilgung_annual: float = Field(default=0.0, strict=True, ge=0.0, le=1e9, allow_inf_nan=False)


class REClosingCostsModel(RealEstateRequestModel):
    transfer_tax_pct: float = Field(default=0.06, strict=True, ge=0.0, le=0.30, allow_inf_nan=False)
    notary_pct: float = Field(default=0.015, strict=True, ge=0.0, le=0.10, allow_inf_nan=False)
    broker_pct: float = Field(default=0.0357, strict=True, ge=0.0, le=0.20, allow_inf_nan=False)


class REOngoingModel(RealEstateRequestModel):
    property_tax_annual_pct: float = Field(default=0.002, strict=True, ge=0.0, le=0.10, allow_inf_nan=False)
    insurance_annual: float = Field(default=600.0, strict=True, ge=0.0, le=1e7, allow_inf_nan=False)
    maintenance_pct: float = Field(default=0.01, strict=True, ge=0.0, le=0.20, allow_inf_nan=False)
    hoa_monthly: float = Field(default=250.0, strict=True, ge=0.0, le=1e6, allow_inf_nan=False)


class RETaxOnSaleModel(RealEstateRequestModel):
    capital_gains_pct: float = Field(default=0.0, strict=True, ge=0.0, le=0.6, allow_inf_nan=False)
    holding_period_exempt_years: int = Field(default=10, strict=True, ge=0, le=100)
    mortgage_interest_deductible: bool = False
    selling_cost_pct: float = Field(default=0.02, strict=True, ge=0.0, le=0.30, allow_inf_nan=False)
    tax_year: Literal[2025] = 2025
    depreciation_claimed_annual: float | None = Field(default=None, strict=True, ge=0.0, le=1e9, allow_inf_nan=False)
    br_exemption: Literal["none", "unique_property", "residential_reinvestment"] = "none"
    br_reinvestment_pct: float = Field(default=0.0, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)

    @field_validator("mortgage_interest_deductible")
    @classmethod
    def reject_unsupported_mortgage_interest_deduction(cls, value: bool) -> bool:
        if value:
            raise ValueError(
                "mortgage_interest_deductible=true is unsupported because no jurisdiction-specific tax model exists"
            )
        return value


class RERentalIncomeTaxModel(RealEstateRequestModel):
    annual_rate: float = Field(default=0.0, strict=True, ge=0.0, le=0.6, allow_inf_nan=False)
    deductible_expenses_pct: float = Field(default=0.0, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)


def _validate_property_sale_policy(
    country: Literal["de", "br"], usage: Literal["primary", "investment"], policy: RETaxOnSaleModel
) -> None:
    if country == "de":
        if policy.holding_period_exempt_years != 10:
            raise ValueError("German §23 EStG holding-period threshold must be 10 years")
        if policy.br_exemption != "none" or policy.br_reinvestment_pct != 0:
            raise ValueError("Brazilian exemptions cannot be used for a German property")
        if usage == "investment":
            if policy.capital_gains_pct <= 0:
                raise ValueError("German investment analysis requires a positive marginal sale-tax rate")
            if policy.depreciation_claimed_annual is None:
                raise ValueError("German investment analysis requires depreciation_claimed_annual")
        return

    if policy.holding_period_exempt_years != 0:
        raise ValueError("Brazilian property-sale policy does not use a holding-period exemption")
    if policy.capital_gains_pct != 0:
        raise ValueError("Brazilian property-sale tax uses statutory progressive brackets, not a flat rate")
    if policy.depreciation_claimed_annual is not None:
        raise ValueError("German depreciation cannot be used for a Brazilian property")
    if policy.br_exemption == "residential_reinvestment":
        if policy.br_reinvestment_pct <= 0:
            raise ValueError("Brazilian residential reinvestment requires a positive reinvestment fraction")
    elif policy.br_reinvestment_pct != 0:
        raise ValueError("Brazilian reinvestment fraction requires residential_reinvestment exemption")


def _validate_realestate_currency_context(
    country: Literal["de", "br"], analysis_currency: str, brl_to_analysis_rate: float | None
) -> None:
    if country == "br":
        if brl_to_analysis_rate is None:
            raise ValueError("Brazilian analysis requires a positive finite brl_to_analysis_rate")
        return
    if brl_to_analysis_rate is not None:
        raise ValueError("brl_to_analysis_rate must be null or omitted for German analysis")


class RealEstateRequest(RealEstateRequestModel):
    analysis_currency: str = Field(..., min_length=3, max_length=3, pattern=r"^[A-Z]{3}$")
    brl_to_analysis_rate: float | None = Field(default=None, strict=True, gt=0.0, allow_inf_nan=False)
    property_price: float = Field(default=500_000.0, strict=True, gt=0.0, le=1e10, allow_inf_nan=False)
    mortgage: REMortgageModel = Field(default_factory=REMortgageModel)
    closing_costs: REClosingCostsModel = Field(default_factory=REClosingCostsModel)
    ongoing: REOngoingModel = Field(default_factory=REOngoingModel)
    tax_on_sale: RETaxOnSaleModel = Field(default_factory=RETaxOnSaleModel)
    monthly_rent: float = Field(default=1500.0, strict=True, ge=0.0, le=1e8, allow_inf_nan=False)
    rent_growth_annual_pct: float = Field(default=0.02, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    investment_return_annual: float = Field(default=0.07, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    inflation_rate: float = Field(default=0.02, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    appreciation_mode: Literal["inflation", "fixed"] = "inflation"
    fixed_appreciation_rate: float = Field(default=0.0, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    holding_years: int = Field(default=30, strict=True, ge=1, le=200)
    initial_wealth: float = Field(default=600_000.0, strict=True, ge=0.0, le=1e12, allow_inf_nan=False)
    monthly_savings: float = Field(default=1500.0, strict=True, ge=0.0, le=1e8, allow_inf_nan=False)
    country: Literal["de", "br"] = "de"
    usage: Literal["primary", "investment"] = "primary"
    vacancy_rate: float = Field(default=0.05, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    property_mgmt_pct: float = Field(default=0.0, strict=True, ge=0.0, le=0.30, allow_inf_nan=False)
    rental_income_tax: RERentalIncomeTaxModel = Field(default_factory=RERentalIncomeTaxModel)
    request_id: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def validate_upfront_cash(self) -> "RealEstateRequest":
        upfront = real_estate_upfront_cash(
            self.property_price,
            self.mortgage.down_payment_pct,
            ClosingCosts(
                transfer_tax_pct=self.closing_costs.transfer_tax_pct,
                notary_pct=self.closing_costs.notary_pct,
                broker_pct=self.closing_costs.broker_pct,
            ),
        )
        if positive_money_exceeds(upfront, self.initial_wealth):
            raise ValueError(
                f"upfront cash required ({upfront:.2f}) must be <= initial_wealth ({self.initial_wealth:.2f})"
            )
        _validate_property_sale_policy(self.country, self.usage, self.tax_on_sale)
        _validate_realestate_currency_context(self.country, self.analysis_currency, self.brl_to_analysis_rate)
        if (
            self.country == "br"
            and self.tax_on_sale.br_exemption == "unique_property"
            and self.brl_to_analysis_rate is not None
            and self.property_price > 440_000.0 * self.brl_to_analysis_rate
        ):
            raise ValueError(
                "Brazilian unique-property exemption is inapplicable: "
                "property_price exceeds the converted R$440,000 threshold"
            )
        return self


class _RealEstateAbandoned(RuntimeError):
    pass


def _realestate_cancel_check(cancelled: threading.Event) -> None:
    if cancelled.is_set():
        raise _RealEstateAbandoned("real-estate request was abandoned")


def _run_realestate_analysis(cfg: RealEstateConfig, cancelled: threading.Event) -> dict:
    def cancel_check() -> None:
        _realestate_cancel_check(cancelled)

    cancel_check()
    return RealEstateEngine().run(cfg, cancel_check=cancel_check)


def _run_realestate_sweep(
    cfg: RealEstateConfig,
    sweep: SweepConfig,
    cancelled: threading.Event,
) -> dict:
    def cancel_check() -> None:
        _realestate_cancel_check(cancelled)

    cancel_check()
    return RealEstateEngine().price_sweep(cfg, sweep, cancel_check=cancel_check)


@router.post("/api/realestate")
async def realestate(request: Request):
    t_start = time.time()

    try:
        body = await request.json()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {e}")

    try:
        req = RealEstateRequest.model_validate(body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=f"Validation error: {exc}")

    cfg = RealEstateConfig(
        property_price=req.property_price,
        mortgage=MortgageConfig(
            type=req.mortgage.type,
            annual_rate=req.mortgage.annual_rate,
            term_years=req.mortgage.term_years,
            down_payment_pct=req.mortgage.down_payment_pct,
            initial_tilgung_pct=req.mortgage.initial_tilgung_pct,
            sondertilgung_annual=req.mortgage.sondertilgung_annual,
        ),
        closing_costs=ClosingCosts(
            transfer_tax_pct=req.closing_costs.transfer_tax_pct,
            notary_pct=req.closing_costs.notary_pct,
            broker_pct=req.closing_costs.broker_pct,
        ),
        ongoing=OngoingCosts(
            property_tax_annual_pct=req.ongoing.property_tax_annual_pct,
            insurance_annual=req.ongoing.insurance_annual,
            maintenance_pct=req.ongoing.maintenance_pct,
            hoa_monthly=req.ongoing.hoa_monthly,
        ),
        tax_on_sale=TaxOnSale(
            capital_gains_pct=req.tax_on_sale.capital_gains_pct,
            holding_period_exempt_years=req.tax_on_sale.holding_period_exempt_years,
            mortgage_interest_deductible=req.tax_on_sale.mortgage_interest_deductible,
            selling_cost_pct=req.tax_on_sale.selling_cost_pct,
            tax_year=req.tax_on_sale.tax_year,
            depreciation_claimed_annual=req.tax_on_sale.depreciation_claimed_annual,
            br_exemption=req.tax_on_sale.br_exemption,
            br_reinvestment_pct=req.tax_on_sale.br_reinvestment_pct,
        ),
        monthly_rent=req.monthly_rent,
        rent_growth_annual_pct=req.rent_growth_annual_pct,
        investment_return_annual=req.investment_return_annual,
        inflation_rate=req.inflation_rate,
        appreciation_mode=req.appreciation_mode,
        fixed_appreciation_rate=req.fixed_appreciation_rate,
        holding_years=req.holding_years,
        initial_wealth=req.initial_wealth,
        monthly_savings=req.monthly_savings,
        country=req.country,
        analysis_currency=req.analysis_currency,
        brl_to_analysis_rate=req.brl_to_analysis_rate,
        usage=req.usage,
        vacancy_rate=req.vacancy_rate,
        property_mgmt_pct=req.property_mgmt_pct,
        rental_income_tax=RentalIncomeTax(
            annual_rate=req.rental_income_tax.annual_rate,
            deductible_expenses_pct=req.rental_income_tax.deductible_expenses_pct,
        ),
    )

    try:
        results = await worker_tasks._await_cooperative_worker(
            request,
            _run_realestate_analysis,
            _RealEstateAbandoned,
            "real-estate",
            cfg,
        )
    except _RealEstateAbandoned:
        raise asyncio.CancelledError
    except Exception:
        api_errors._raise_internal_error("Real estate")

    results["elapsed_seconds"] = round(time.time() - t_start, 2)
    if req.request_id is not None:
        results["request_id"] = req.request_id
    return JSONResponse(content=results)


@router.get("/api/realestate/presets/{country}")
def realestate_presets(country: str):
    if country not in COUNTRY_PRESETS:
        raise HTTPException(status_code=404, detail=f"Unknown country: {country}. Use: de, br, us")

    preset = COUNTRY_PRESETS[country].copy()

    live_rate = fetch_mortgage_rate(country)
    preset["live_rate"] = live_rate is not None
    if live_rate is not None:
        preset["mortgage"] = {**preset["mortgage"], "annual_rate": live_rate}

    return JSONResponse(content=preset)


class SweepRequest(RealEstateRequestModel):
    analysis_currency: str = Field(..., min_length=3, max_length=3, pattern=r"^[A-Z]{3}$")
    brl_to_analysis_rate: float | None = Field(default=None, strict=True, gt=0.0, allow_inf_nan=False)
    mortgage: REMortgageModel = Field(default_factory=REMortgageModel)
    closing_costs: REClosingCostsModel = Field(default_factory=REClosingCostsModel)
    ongoing: REOngoingModel = Field(default_factory=REOngoingModel)
    tax_on_sale: RETaxOnSaleModel = Field(default_factory=RETaxOnSaleModel)
    monthly_rent: float = Field(default=1500.0, strict=True, ge=0.0, le=1e8, allow_inf_nan=False)
    rent_growth_annual_pct: float = Field(default=0.02, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    investment_return_annual: float = Field(default=0.07, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    inflation_rate: float = Field(default=0.02, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    appreciation_mode: Literal["inflation", "fixed"] = "inflation"
    fixed_appreciation_rate: float = Field(default=0.0, strict=True, ge=-0.5, le=0.5, allow_inf_nan=False)
    initial_wealth: float = Field(default=600_000.0, strict=True, ge=0.0, le=1e12, allow_inf_nan=False)
    monthly_savings: float = Field(default=1500.0, strict=True, ge=0.0, le=1e8, allow_inf_nan=False)
    country: Literal["de", "br"] = "de"
    usage: Literal["primary", "investment"] = "primary"
    vacancy_rate: float = Field(default=0.05, strict=True, ge=0.0, le=1.0, allow_inf_nan=False)
    property_mgmt_pct: float = Field(default=0.0, strict=True, ge=0.0, le=0.30, allow_inf_nan=False)
    rental_income_tax: RERentalIncomeTaxModel = Field(default_factory=RERentalIncomeTaxModel)
    monthly_expenses: float = Field(default=5000.0, strict=True, ge=0.0, le=1e8, allow_inf_nan=False)
    fi_multiple: float = Field(default=30.0, strict=True, gt=0.0, le=1000.0, allow_inf_nan=False)
    depreciation_reference_price: float | None = Field(
        default=None,
        strict=True,
        gt=0.0,
        le=1e10,
        allow_inf_nan=False,
    )
    max_price: float = Field(default=0.0, strict=True, ge=0.0, le=1e10, allow_inf_nan=False)
    price_steps: int = Field(default=40, strict=True, ge=10, le=200)
    max_months: int = Field(default=600, strict=True, ge=120, le=1200)
    request_id: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def validate_sweep_has_affordable_positive_price(self) -> "SweepRequest":
        max_price = self.max_price if self.max_price > 0 else max(self.monthly_rent * 400, 1_000_000)
        first_positive_price = next(
            (price for price in real_estate_price_grid(max_price, self.price_steps) if price > 0), 0
        )
        if first_positive_price == 0:
            raise ValueError("sweep price grid has no positive purchase point")
        upfront = real_estate_upfront_cash(
            first_positive_price,
            self.mortgage.down_payment_pct,
            ClosingCosts(
                transfer_tax_pct=self.closing_costs.transfer_tax_pct,
                notary_pct=self.closing_costs.notary_pct,
                broker_pct=self.closing_costs.broker_pct,
            ),
        )
        if positive_money_exceeds(upfront, self.initial_wealth):
            raise ValueError(
                "sweep price grid has no affordable positive purchase point: "
                f"first positive price requires {upfront:.2f} upfront cash, "
                f"initial_wealth is {self.initial_wealth:.2f}"
            )
        _validate_property_sale_policy(self.country, self.usage, self.tax_on_sale)
        if self.country == "de" and self.usage == "investment":
            if self.depreciation_reference_price is None:
                raise ValueError("German investment sweep requires depreciation_reference_price")
        elif self.depreciation_reference_price is not None:
            raise ValueError("depreciation_reference_price is only valid for German investment sweeps")
        _validate_realestate_currency_context(self.country, self.analysis_currency, self.brl_to_analysis_rate)
        return self


@router.post("/api/realestate/sweep")
async def realestate_sweep(request: Request):
    t_start = time.time()

    try:
        body = await request.json()
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {e}")

    try:
        req = SweepRequest.model_validate(body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=f"Validation error: {exc}")

    re_cfg = RealEstateConfig(
        property_price=req.depreciation_reference_price or 0.0,
        mortgage=MortgageConfig(
            type=req.mortgage.type,
            annual_rate=req.mortgage.annual_rate,
            term_years=req.mortgage.term_years,
            down_payment_pct=req.mortgage.down_payment_pct,
            initial_tilgung_pct=req.mortgage.initial_tilgung_pct,
            sondertilgung_annual=req.mortgage.sondertilgung_annual,
        ),
        closing_costs=ClosingCosts(
            transfer_tax_pct=req.closing_costs.transfer_tax_pct,
            notary_pct=req.closing_costs.notary_pct,
            broker_pct=req.closing_costs.broker_pct,
        ),
        ongoing=OngoingCosts(
            property_tax_annual_pct=req.ongoing.property_tax_annual_pct,
            insurance_annual=req.ongoing.insurance_annual,
            maintenance_pct=req.ongoing.maintenance_pct,
            hoa_monthly=req.ongoing.hoa_monthly,
        ),
        tax_on_sale=TaxOnSale(
            capital_gains_pct=req.tax_on_sale.capital_gains_pct,
            holding_period_exempt_years=req.tax_on_sale.holding_period_exempt_years,
            mortgage_interest_deductible=req.tax_on_sale.mortgage_interest_deductible,
            selling_cost_pct=req.tax_on_sale.selling_cost_pct,
            tax_year=req.tax_on_sale.tax_year,
            depreciation_claimed_annual=req.tax_on_sale.depreciation_claimed_annual,
            br_exemption=req.tax_on_sale.br_exemption,
            br_reinvestment_pct=req.tax_on_sale.br_reinvestment_pct,
        ),
        monthly_rent=req.monthly_rent,
        rent_growth_annual_pct=req.rent_growth_annual_pct,
        investment_return_annual=req.investment_return_annual,
        inflation_rate=req.inflation_rate,
        appreciation_mode=req.appreciation_mode,
        fixed_appreciation_rate=req.fixed_appreciation_rate,
        holding_years=30,
        initial_wealth=req.initial_wealth,
        monthly_savings=req.monthly_savings,
        country=req.country,
        analysis_currency=req.analysis_currency,
        brl_to_analysis_rate=req.brl_to_analysis_rate,
        usage=req.usage,
        vacancy_rate=req.vacancy_rate,
        property_mgmt_pct=req.property_mgmt_pct,
        rental_income_tax=RentalIncomeTax(
            annual_rate=req.rental_income_tax.annual_rate,
            deductible_expenses_pct=req.rental_income_tax.deductible_expenses_pct,
        ),
    )

    sweep_cfg = SweepConfig(
        monthly_expenses=req.monthly_expenses,
        fi_multiple=req.fi_multiple,
        max_price=req.max_price,
        price_steps=req.price_steps,
        max_months=req.max_months,
    )

    try:
        result = await worker_tasks._await_cooperative_worker(
            request,
            _run_realestate_sweep,
            _RealEstateAbandoned,
            "real-estate sweep",
            re_cfg,
            sweep_cfg,
        )
    except _RealEstateAbandoned:
        raise asyncio.CancelledError
    except Exception:
        api_errors._raise_internal_error("Real estate sweep")

    result["elapsed_seconds"] = round(time.time() - t_start, 2)
    if req.request_id is not None:
        result["request_id"] = req.request_id
    return JSONResponse(content=result)
