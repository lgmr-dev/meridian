import logging
import math
import os
import tempfile
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from server.platform.market_data import downloads as market_downloads
from server.platform.market_data.fx_history import fx_monthly_returns
from server.platform.market_data.hicp_history import download_hicp

logger = logging.getLogger(__name__)

EUR_HICP_TRUNCATION_WARNING = "EUR mode truncated to HICP coverage 1996+; pre-1996 ticker data discarded"
RETIREMENT_SAMPLE_PATH_LIMIT = 32
VULNERABILITY_HORIZON_MONTHS = 60
WEIGHT_SUM_TOLERANCE = 1e-6
_MONTH_GRID_TOLERANCE = 1e-9


@dataclass
class TickerWeight:
    ticker: str
    weight: float


@dataclass
class TaxConfig:
    capital_gains_rate: float = 0.2638
    dividend_rate: float = 0.2638
    dividend_yield_estimate: float = 0.02
    withdrawal_gain_fraction: float = 0.85


def _validate_effective_withdrawal_tax(tax: TaxConfig) -> None:
    effective_tax = tax.withdrawal_gain_fraction * tax.capital_gains_rate
    if effective_tax >= 0.99:
        raise ValueError(
            "effective withdrawal tax (withdrawal_gain_fraction × capital_gains_rate) must be < 0.99; "
            f"got {effective_tax:.4f}. Fixed-real withdrawals cannot preserve "
            "after-tax spending when nearly all proceeds are taxed."
        )


@dataclass
class GlidePathConfig:
    start_weights: list[TickerWeight] = field(default_factory=list)
    end_weights: list[TickerWeight] = field(default_factory=list)
    glide_years: int = 10


@dataclass
class GoalSavings:
    monthly_contribution: float = 2000.0
    start_year: float = 0.0


@dataclass
class GuardrailConfig:
    """Guyton and Klinger (2006), "Decision Rules and Maximum Initial Withdrawal Rates", Journal of Financial Planning."""

    initial_rate: float = 0.04
    upper_guard_pct: float = 0.20
    lower_guard_pct: float = 0.20
    cut_pct: float = 0.10
    raise_pct: float = 0.10
    no_cut_last_years: int = 10


@dataclass
class GoalRetirement:
    withdrawal_method: str = "fixed_real"
    monthly_withdrawal: float = 3000.0
    withdrawal_rate: float = 0.04
    start_year: float = 10.0
    guardrails: GuardrailConfig | None = None


@dataclass
class CashFlowPhase:
    name: str = ""
    start_year: float = 0.0
    end_year: float | None = None

    monthly_contribution: float = 0.0
    monthly_withdrawal: float = 0.0
    withdrawal_method: str = "fixed_real"
    withdrawal_rate: float = 0.04
    guardrails: GuardrailConfig | None = None

    portfolio_weights: list[TickerWeight] | None = None


def _resolve_phases(cfg: "SimulationConfig") -> list[CashFlowPhase]:
    if cfg.phases:
        return sorted(cfg.phases, key=lambda p: p.start_year)
    savings_month = _phase_year_to_month(cfg.savings.start_year, "savings.start_year")
    retirement_month = _phase_year_to_month(cfg.retirement.start_year, "retirement.start_year")
    if savings_month > retirement_month:
        raise ValueError("savings.start_year must be <= retirement.start_year in the legacy two-phase plan")
    return [
        CashFlowPhase(
            name="Savings",
            start_year=cfg.savings.start_year,
            end_year=cfg.retirement.start_year,
            monthly_contribution=cfg.savings.monthly_contribution,
        ),
        CashFlowPhase(
            name="Retirement",
            start_year=cfg.retirement.start_year,
            monthly_withdrawal=cfg.retirement.monthly_withdrawal,
            withdrawal_method=cfg.retirement.withdrawal_method,
            withdrawal_rate=cfg.retirement.withdrawal_rate,
            guardrails=cfg.retirement.guardrails,
        ),
    ]


def _phase_year_to_month(year: float, field_name: str) -> int:
    if isinstance(year, bool) or not math.isfinite(year) or year < 0:
        raise ValueError(f"{field_name} must be a finite non-negative year")
    raw_month = year * 12.0
    month = round(raw_month)
    if not math.isclose(raw_month, month, rel_tol=0.0, abs_tol=_MONTH_GRID_TOLERANCE):
        raise ValueError(f"{field_name} must fall on a whole-month boundary; got year {year}")
    return int(month)


def _get_phase_at_month(month: int, phases: list[CashFlowPhase]) -> CashFlowPhase:
    for phase in reversed(phases):
        start_month = _phase_year_to_month(phase.start_year, f"phase {phase.name!r} start_year")
        end_month = (
            _phase_year_to_month(phase.end_year, f"phase {phase.name!r} end_year")
            if phase.end_year is not None
            else 999999
        )
        if start_month <= month < end_month:
            return phase
    return CashFlowPhase(name="Idle")


def _withdrawal_is_active(phase: CashFlowPhase) -> bool:
    if phase.withdrawal_method == "fixed_real":
        return phase.monthly_withdrawal > 0
    if phase.withdrawal_method == "pct_portfolio":
        return phase.withdrawal_rate > 0
    if phase.withdrawal_method == "guyton_klinger":
        return True
    raise ValueError(f"Unknown withdrawal_method {phase.withdrawal_method!r}")


def _get_retire_month(phases: list[CashFlowPhase]) -> int:
    for phase in phases:
        if _withdrawal_is_active(phase):
            return _phase_year_to_month(phase.start_year, f"phase {phase.name!r} start_year")
    return 999999


def _validate_phases(
    phases: list[CashFlowPhase],
    *,
    total_months: int,
    require_start_in_horizon: bool = True,
    allow_empty_phases: bool = False,
) -> None:
    previous_end: int | None = None
    for i, p in enumerate(phases):
        start_month = _phase_year_to_month(p.start_year, f"phase {i} ({p.name!r}) start_year")
        end_month = (
            _phase_year_to_month(p.end_year, f"phase {i} ({p.name!r}) end_year") if p.end_year is not None else None
        )
        if require_start_in_horizon and start_month >= total_months:
            raise ValueError(
                f"Phase {i} ({p.name!r}) starts at month {start_month}, outside the {total_months}-month simulation"
            )
        if end_month is not None and (end_month < start_month or (end_month == start_month and not allow_empty_phases)):
            raise ValueError(f"Phase {i} ({p.name!r}) end_year must be after start_year on the month grid")
        if i > 0 and (previous_end is None or start_month < previous_end):
            raise ValueError("cash-flow phases must not overlap on the converted month grid")
        previous_end = end_month
        if p.withdrawal_method == "guyton_klinger" and p.guardrails is None:
            raise ValueError(
                f"Phase {i} ({p.name!r}): withdrawal_method='guyton_klinger' "
                "requires a GuardrailConfig — got None. Configure guardrails "
                "or pick a different method."
            )
        if p.withdrawal_method not in {"fixed_real", "pct_portfolio", "guyton_klinger"}:
            raise ValueError(f"Phase {i} ({p.name!r}): unknown withdrawal_method {p.withdrawal_method!r}")


@dataclass
class SimulationConfig:
    initial_wealth: float = 600_000.0
    simulation_years: int = 100
    display_years: int = 40
    n_simulations: int = 2000

    block_min_months: int = 6
    block_max_months: int = 24

    glide: GlidePathConfig = field(default_factory=GlidePathConfig)
    savings: GoalSavings = field(default_factory=GoalSavings)
    retirement: GoalRetirement = field(default_factory=GoalRetirement)
    tax: TaxConfig = field(default_factory=TaxConfig)
    denomination: str = "USD"

    phases: list[CashFlowPhase] = field(default_factory=list)

    order_cost: float = 0.0
    order_cost_pct: float = 0.001

    milestones_equity: list[int] = field(default_factory=lambda: [500_000, 1_000_000, 2_000_000, 5_000_000])
    milestones_withdrawal: list[int] = field(default_factory=lambda: [3000, 5000, 7500, 10000])
    withdrawal_multiplier: float = 360.0


def _validate_milestone_targets(values: list[int], field_name: str) -> np.ndarray:
    if type(values) is not list or len(values) > 100:
        raise ValueError(f"{field_name} must be a list with at most 100 targets")
    if any(type(target) is not int or target < 0 or target > 1_000_000_000_000 for target in values):
        raise ValueError(f"{field_name} values must be whole-unit integers between 0 and 1000000000000")
    if len(values) != len(set(values)):
        raise ValueError(f"{field_name} must contain unique whole-unit targets")
    return np.asarray(values, dtype=np.float64)


def _with_month_period_index(obj: pd.DataFrame | pd.Series) -> tuple[pd.DataFrame | pd.Series, pd.Series | None]:
    out = obj.copy()
    if isinstance(out.index, pd.PeriodIndex):
        return out, None
    dates = pd.DatetimeIndex(out.index)
    periods = dates.to_period("M")
    out.index = periods
    return out, pd.Series(dates, index=periods)


def _restore_month_index(obj: pd.DataFrame | pd.Series, mapper: pd.Series | None) -> pd.DataFrame | pd.Series:
    if mapper is None:
        return obj
    out = obj.copy()
    out.index = pd.DatetimeIndex(mapper.loc[out.index].to_numpy())
    return out


def _monthly_price_returns(levels: pd.Series, ticker: str, label: str) -> pd.Series:
    returns = levels.pct_change(fill_method=None).iloc[1:]
    finite = np.isfinite(returns.to_numpy(dtype=float))
    if not finite.all():
        bad = int(np.flatnonzero(~finite)[0])
        raise ValueError(f"Non-finite {label} return for {ticker} at {returns.index[bad].to_period('M')}")
    returns.name = ticker
    return returns


def apply_nominal_denomination_transform(
    returns: pd.DataFrame,
    denomination: str,
    data_dir: str,
    *,
    source_currencies: dict[str, str] | None = None,
) -> pd.DataFrame:
    if denomination not in {"USD", "EUR"}:
        raise ValueError(f"Unsupported denomination {denomination!r}; expected 'USD' or 'EUR'")

    _require_usd_price_currencies(list(returns.columns), source_currencies or {})
    if denomination == "USD":
        return returns

    returns_period, index_mapper = _with_month_period_index(returns)
    fx_ret = fx_monthly_returns(data_dir).rename("__fx__")
    aligned = returns_period.join(fx_ret, how="inner")
    if aligned.empty:
        raise ValueError("No overlapping history remains after aligning ticker returns with EUR/USD FX history")
    finite_mask = np.isfinite(aligned.to_numpy(dtype=float))
    if not finite_mask.all():
        bad_row, bad_col = np.argwhere(~finite_mask)[0]
        raise ValueError(
            f"Non-finite EUR denomination input in {aligned.columns[int(bad_col)]} at {aligned.index[int(bad_row)]}"
        )

    fx_col = aligned.pop("__fx__")
    eur_returns = (1.0 + aligned).mul(1.0 + fx_col, axis=0) - 1.0
    return _restore_month_index(eur_returns, index_mapper)


def apply_denomination_transform(
    returns: pd.DataFrame,
    cpi: pd.Series,
    denomination: str,
    data_dir: str,
    *,
    source_currencies: dict[str, str] | None = None,
) -> tuple[pd.DataFrame, pd.Series]:
    if denomination == "USD":
        _require_usd_price_currencies(list(returns.columns), source_currencies or {})
        return returns, cpi

    eur_returns = apply_nominal_denomination_transform(
        returns,
        denomination,
        data_dir,
        source_currencies=source_currencies,
    )
    eur_period, index_mapper = _with_month_period_index(eur_returns)

    hicp_monthly = market_downloads._monthly_inflation_rates(download_hicp(data_dir), "HICP").rename("__cpi")
    if len(eur_period) and len(hicp_monthly) and eur_period.index.min() < hicp_monthly.index.min():
        logger.warning(EUR_HICP_TRUNCATION_WARNING)

    combined = pd.concat([eur_period, hicp_monthly], axis=1, join="inner")
    if combined.empty:
        raise ValueError("No overlapping EUR return/HICP history remains after denomination transform")
    finite_mask = np.isfinite(combined.to_numpy(dtype=float))
    if not finite_mask.all():
        bad_row, bad_col = np.argwhere(~finite_mask)[0]
        bad_date = combined.index[int(bad_row)]
        bad_name = str(combined.columns[int(bad_col)])
        raise ValueError(f"Non-finite EUR denomination input in {bad_name} at {bad_date}")

    out_returns = combined[list(returns.columns)]
    out_cpi = combined["__cpi"]
    return (
        _restore_month_index(out_returns, index_mapper),
        _restore_month_index(out_cpi, index_mapper),
    )


def load_nominal_returns(
    data_dir: str,
    tickers: list[str],
    data_source: str = "yfinance",
    denomination: str = "USD",
) -> pd.DataFrame:
    dfs = []
    source_currencies: dict[str, str] = {}
    for ticker in tickers:
        effective_source = market_downloads._effective_ticker_data_source(ticker, data_source)
        path = market_downloads._ticker_csv_path(data_dir, ticker, effective_source)
        if not os.path.exists(path):
            raise FileNotFoundError(f"{ticker}.csv not found in {data_dir}")
        source_currencies[ticker] = market_downloads._read_ticker_manifest(path, ticker, effective_source)[
            "price_currency"
        ]
        levels = market_downloads._load_monthly_price_levels(path, ticker)
        dfs.append(_monthly_price_returns(levels["Adj Close"], ticker, "total-return"))

    nominal = pd.concat(dfs, axis=1, join="inner").dropna()
    if nominal.empty:
        raise ValueError(f"No overlapping monthly return history remains after aligning tickers {tickers}")
    finite_mask = np.isfinite(nominal.to_numpy(dtype=float))
    if not finite_mask.all():
        bad_row, bad_col = np.argwhere(~finite_mask)[0]
        raise ValueError(
            f"Non-finite aligned Strategy input in {nominal.columns[int(bad_col)]} at "
            f"{nominal.index[int(bad_row)].to_period('M')}"
        )
    return apply_nominal_denomination_transform(
        nominal,
        denomination,
        data_dir,
        source_currencies=source_currencies,
    )


def _require_usd_price_currencies(
    tickers: list[str] | pd.Index,
    source_currencies: dict[str, object],
) -> dict[str, str]:
    ticker_names = [str(ticker) for ticker in tickers]
    missing_tickers = [ticker for ticker in ticker_names if ticker not in source_currencies]
    if missing_tickers:
        raise ValueError(
            "Strategy calculations require provider-reported source currency for every ticker; "
            f"missing currency metadata: {missing_tickers}"
        )
    normalized_currencies = {
        ticker: market_downloads._normalize_price_currency(source_currencies[ticker], ticker) for ticker in ticker_names
    }
    non_usd_tickers = {ticker: currency for ticker, currency in normalized_currencies.items() if currency != "USD"}
    if non_usd_tickers:
        raise ValueError(
            "Strategy calculations only support provider-confirmed USD-priced tickers; "
            f"non-USD source currencies: {non_usd_tickers}"
        )
    return normalized_currencies


def load_data(
    data_dir: str,
    tickers: list[str],
    data_source: str = "yfinance",
    denomination: str = "USD",
) -> tuple[pd.DataFrame, pd.Series]:
    if denomination == "EUR":
        nominal = load_nominal_returns(data_dir, tickers, data_source, denomination)
        nominal_period, index_mapper = _with_month_period_index(nominal)
        hicp = market_downloads._monthly_inflation_rates(download_hicp(data_dir), "HICP").rename("__cpi")
        combined_eur = pd.concat([nominal_period, hicp], axis=1, join="inner")
        if combined_eur.empty:
            raise ValueError("No overlapping EUR return/HICP history remains after denomination transform")
        finite_mask = np.isfinite(combined_eur.to_numpy(dtype=float))
        if not finite_mask.all():
            bad_row, bad_col = np.argwhere(~finite_mask)[0]
            raise ValueError(
                f"Non-finite EUR denomination input in {combined_eur.columns[int(bad_col)]} at "
                f"{combined_eur.index[int(bad_row)]}"
            )
        return (
            _restore_month_index(combined_eur[tickers], index_mapper),
            _restore_month_index(combined_eur["__cpi"], index_mapper),
        )

    inf_path = market_downloads._inflation_csv_path(data_dir)
    if not os.path.exists(inf_path):
        raise FileNotFoundError(
            f"inflation.csv not found in {data_dir}. Expected columns: Date, CPI (monthly, e.g. FRED CPIAUCSL)"
        )
    cpi_raw = pd.read_csv(inf_path)
    if "Date" not in cpi_raw.columns:
        raise ValueError("inflation.csv must have a 'Date' column")
    if "CPI" not in cpi_raw.columns:
        alt = [c for c in cpi_raw.columns if "cpi" in c.lower() or "inf" in c.lower()]
        if alt:
            cpi_raw = cpi_raw.rename(columns={alt[0]: "CPI"})
        else:
            raise ValueError("inflation.csv must have a 'CPI' column")
    cpi_levels = market_downloads._validate_raw_monthly_inflation_levels(cpi_raw.set_index("Date")["CPI"], "CPI")
    cpi_end = cpi_levels.resample("ME").last()
    inflation_monthly = market_downloads._monthly_inflation_rates(cpi_end, "CPI")

    dfs = []
    source_currencies: dict[str, str] = {}
    for t in tickers:
        effective_source = market_downloads._effective_ticker_data_source(t, data_source)
        path = market_downloads._ticker_csv_path(data_dir, t, effective_source)
        if not os.path.exists(path):
            raise FileNotFoundError(f"{t}.csv not found in {data_dir}")
        source_currencies[t] = market_downloads._read_ticker_manifest(path, t, effective_source)["price_currency"]
        monthly_levels = market_downloads._load_monthly_price_levels(path, t)
        dfs.append(_monthly_price_returns(monthly_levels["Adj Close"], t, "total-return"))

    nominal_df = pd.concat(dfs, axis=1)

    combined = pd.concat([nominal_df, inflation_monthly.rename("__cpi")], axis=1).dropna()
    if combined.empty:
        raise ValueError(
            "No overlapping finite monthly return/CPI history remains after aligning "
            f"tickers {tickers} with inflation.csv"
        )
    finite_mask = np.isfinite(combined.to_numpy(dtype=float))
    if not finite_mask.all():
        bad_row, bad_col = np.argwhere(~finite_mask)[0]
        raise ValueError(
            f"Non-finite aligned Strategy input in {combined.columns[int(bad_col)]} at "
            f"{combined.index[int(bad_row)].to_period('M')}"
        )
    returns, cpi = apply_denomination_transform(
        combined[tickers],
        combined["__cpi"],
        "USD",
        data_dir,
        source_currencies=source_currencies,
    )
    return returns, cpi


_BOOTSTRAP_BATCH_ELEMENTS = 1_000_000


def strategy_projection_seed(base_seed: int) -> int:
    return (base_seed + 1) % (2**32)


def generate_bootstrap_index_matrix(
    n_simulations: int,
    total_months: int,
    history_len: int,
    block_min: int,
    block_max: int,
    rng: np.random.Generator,
    cancel_check: Callable[[], None] | None = None,
) -> np.ndarray:
    if history_len <= 0:
        raise ValueError("history_len must be positive for circular block bootstrap")
    if n_simulations <= 0 or total_months <= 0:
        raise ValueError("n_simulations and total_months must be positive")
    if block_min <= 0 or block_max < block_min:
        raise ValueError("bootstrap block bounds must satisfy 1 <= block_min <= block_max")
    pair_lows = np.array([block_min, 0], dtype=np.int64)
    pair_highs = np.array([block_max + 1, history_len], dtype=np.int64)
    mean_block = (block_min + block_max) / 2.0
    batch_size = max(1, min(n_simulations, _BOOTSTRAP_BATCH_ELEMENTS // total_months))
    idx_matrix = np.empty((n_simulations, total_months), dtype=np.int32)
    for first in range(0, n_simulations, batch_size):
        if cancel_check is not None:
            cancel_check()
        rows = min(batch_size, n_simulations - first)
        state = rng.bit_generator.state
        expected_pairs = int(rows * (total_months / mean_block + 1.0) * 1.1) + 16
        draws = [rng.integers(np.tile(pair_lows, expected_pairs), np.tile(pair_highs, expected_pairs))]
        while True:
            values = np.concatenate(draws)
            lengths = values[0::2]
            pair_count = len(lengths)
            cumulative = np.concatenate(([0], np.cumsum(lengths)))
            next_start = np.empty(pair_count + 2, dtype=np.int64)
            next_start[:pair_count] = np.searchsorted(cumulative, cumulative[:-1] + total_months)
            next_start[pair_count:] = pair_count + 1
            row_start = np.zeros(rows, dtype=np.int64)
            jump = next_start
            step = 0
            while (1 << step) < rows:
                selected = ((np.arange(rows) >> step) & 1).astype(bool)
                row_start[selected] = jump[row_start[selected]]
                jump = jump[jump]
                step += 1
            used_pairs = int(next_start[row_start[-1]])
            if used_pairs <= pair_count:
                break
            extra_pairs = int(rows * (total_months / mean_block) * 0.1) + 16
            draws.append(rng.integers(np.tile(pair_lows, extra_pairs), np.tile(pair_highs, extra_pairs)))
        rng.bit_generator.state = state
        rng.integers(np.tile(pair_lows, used_pairs), np.tile(pair_highs, used_pairs))

        lengths = lengths[:used_pairs]
        starts = values[1 : 2 * used_pairs : 2]
        row_of_pair = np.repeat(np.arange(rows), np.diff(np.append(row_start, used_pairs)))
        offset = cumulative[:used_pairs] - cumulative[row_start[row_of_pair]]
        take = np.minimum(lengths, total_months - offset)
        first_element = np.cumsum(take) - take
        within = np.arange(rows * total_months) - np.repeat(first_element, take)
        block_values = (np.repeat(starts, take) + within) % history_len
        idx_matrix[first : first + rows] = block_values.reshape(rows, total_months)
    return idx_matrix


def build_weight_schedule(
    n_tickers: int,
    total_months: int,
    retire_month: int,
    glide_months: int,
    start_w: np.ndarray,
    end_w: np.ndarray,
) -> np.ndarray:
    t = np.arange(total_months, dtype=float)
    if glide_months == 0:
        alpha = (t >= retire_month).astype(float)
    else:
        glide_start = float(retire_month - glide_months)
        alpha = np.clip((t - glide_start) / glide_months, 0.0, 1.0)
    return start_w[np.newaxis, :] * (1.0 - alpha[:, np.newaxis]) + end_w[np.newaxis, :] * alpha[:, np.newaxis]


def _checked_simulation_arithmetic(
    boundary: str,
    operation: Callable[..., np.ndarray | np.generic | float],
    *operands: object,
) -> np.ndarray | np.generic | float:
    try:
        with np.errstate(over="raise", invalid="raise", divide="raise"):
            value = operation(*operands)
    except (FloatingPointError, OverflowError, ZeroDivisionError) as exc:
        raise ValueError(f"Non-finite simulation arithmetic at {boundary}") from exc
    if not np.isfinite(value).all():
        raise ValueError(f"Non-finite simulation arithmetic at {boundary}")
    return value


class MonteCarloEngine:
    estimated_cpi_months: Sequence[str] = ()

    def __init__(self, data_dir: str, data_source: str = "yfinance"):
        self.data_dir = data_dir
        self._data_source = data_source
        self.nominal_returns: pd.DataFrame | None = None
        self.cpi_monthly: pd.Series | None = None
        self.tickers: list[str] = []

    def load(self, tickers: list[str], denomination: str = "USD"):
        self.tickers = tickers
        self.nominal_returns, self.cpi_monthly = load_data(self.data_dir, tickers, self._data_source, denomination)
        history = self.nominal_returns.index
        self.estimated_cpi_months = (
            market_downloads.estimated_cpi_months(self.data_dir, history[0], history[-1])
            if denomination == "USD"
            else ()
        )
        return self

    def run(
        self,
        config: SimulationConfig,
        seed: int | None = None,
        cancel_check: Callable[[], None] | None = None,
    ) -> dict:
        """Vulnerability score: Kitces (2008)."""
        if self.nominal_returns is None:
            raise RuntimeError("Call load() before run()")

        cfg = config
        if cancel_check is not None:
            cancel_check()
        total_months = cfg.simulation_years * 12
        display_months = min(cfg.display_years * 12, total_months)
        display_points = display_months + 1

        equity_targets = _validate_milestone_targets(cfg.milestones_equity, "milestones_equity")
        withdrawal_targets = _validate_milestone_targets(cfg.milestones_withdrawal, "milestones_withdrawal")
        if (
            isinstance(cfg.withdrawal_multiplier, bool)
            or not isinstance(cfg.withdrawal_multiplier, (int, float))
            or not math.isfinite(cfg.withdrawal_multiplier)
            or cfg.withdrawal_multiplier <= 0
        ):
            raise ValueError("withdrawal_multiplier must be positive and finite")
        withdrawal_portfolio_targets = _checked_simulation_arithmetic(
            "withdrawal milestone portfolio targets",
            np.multiply,
            withdrawal_targets,
            cfg.withdrawal_multiplier,
        )

        phases = _resolve_phases(cfg)
        _validate_phases(
            phases,
            total_months=total_months,
            require_start_in_horizon=bool(cfg.phases),
            allow_empty_phases=not cfg.phases,
        )
        _validate_effective_withdrawal_tax(cfg.tax)
        retire_month = _get_retire_month(phases)
        glide_months = cfg.glide.glide_years * 12

        start_w, end_w = self._resolve_weights(cfg.glide)
        weight_schedule = build_weight_schedule(
            len(self.tickers),
            total_months,
            retire_month,
            glide_months,
            start_w,
            end_w,
        )

        for p in phases:
            if p.portfolio_weights:
                phase_w = self._resolve_weight_list(p.portfolio_weights)
                start_m = _phase_year_to_month(p.start_year, f"phase {p.name!r} start_year")
                end_m = (
                    min(total_months, _phase_year_to_month(p.end_year, f"phase {p.name!r} end_year"))
                    if p.end_year is not None
                    else total_months
                )
                if start_m < end_m:
                    weight_schedule[start_m:end_m, :] = phase_w

        hist_ret = self.nominal_returns.values.astype(np.float64)
        hist_cpi = self.cpi_monthly.values.astype(np.float64)
        H = len(hist_ret)
        if H <= 0:
            raise ValueError("No overlapping finite monthly return/CPI history available for the requested tickers")

        rng = np.random.default_rng(seed)

        print(f"[engine] Bootstrap: {cfg.n_simulations} sims × {total_months} months (history: {H} months)")
        idx = generate_bootstrap_index_matrix(
            cfg.n_simulations,
            total_months,
            H,
            cfg.block_min_months,
            cfg.block_max_months,
            rng,
            cancel_check,
        )

        div_drag_monthly = _checked_simulation_arithmetic(
            "monthly dividend-tax drag",
            np.divide,
            _checked_simulation_arithmetic(
                "annual dividend-tax drag",
                np.multiply,
                cfg.tax.dividend_yield_estimate,
                cfg.tax.dividend_rate,
            ),
            12.0,
        )

        wealth = _checked_simulation_arithmetic(
            "opening wealth",
            np.full,
            cfg.n_simulations,
            cfg.initial_wealth,
            np.float64,
        )
        cum_inf = np.ones(cfg.n_simulations, dtype=np.float64)
        ruin_mask = wealth < 1.0 if retire_month == 0 else np.zeros(cfg.n_simulations, dtype=bool)
        survival_retire_plus_30_month = (
            min(retire_month + 360, display_months) if 0 <= retire_month <= display_months else None
        )
        cumulative_survival_retire_plus_30 = float(np.mean(~ruin_mask)) if survival_retire_plus_30_month == 0 else None
        if 0 <= retire_month <= display_months:
            retirement_entry_real_wealth = np.full(
                cfg.n_simulations, cfg.initial_wealth if retire_month == 0 else np.nan
            )
        else:
            retirement_entry_real_wealth = np.full(cfg.n_simulations, np.nan)

        real_wealth_paths = np.zeros((cfg.n_simulations, display_points), dtype=np.float64)
        real_wealth_paths[:, 0] = wealth

        equity_first_cross = np.full((cfg.n_simulations, len(equity_targets)), -1, dtype=np.int32)
        withdrawal_first_cross = np.full((cfg.n_simulations, len(withdrawal_targets)), -1, dtype=np.int32)
        if len(equity_targets):
            equity_first_cross[wealth[:, None] >= equity_targets[None, :]] = 0
        if len(withdrawal_portfolio_targets):
            withdrawal_first_cross[wealth[:, None] >= withdrawal_portfolio_targets[None, :]] = 0

        n_sample = min(RETIREMENT_SAMPLE_PATH_LIMIT, cfg.n_simulations)
        sample_idx = rng.choice(cfg.n_simulations, size=n_sample, replace=False)

        effective_tax = cfg.tax.withdrawal_gain_fraction * cfg.tax.capital_gains_rate

        gk_real_anchor = np.zeros(cfg.n_simulations, dtype=np.float64)
        gk_initialized = np.zeros(cfg.n_simulations, dtype=bool)
        active_gk_phase: CashFlowPhase | None = None

        print("[engine] Simulating...")
        for t in range(1, total_months + 1):
            if cancel_check is not None:
                cancel_check()
            transition_start_real_wealth = _checked_simulation_arithmetic(
                f"real wealth at the start of month {t}",
                np.divide,
                wealth,
                cum_inf,
            )
            transition_idx = t - 1
            inflation_multiplier = _checked_simulation_arithmetic(
                f"inflation multiplier at month {t}",
                np.add,
                1.0,
                hist_cpi[idx[:, transition_idx]],
            )
            cum_inf = _checked_simulation_arithmetic(
                f"cumulative inflation at month {t}",
                np.multiply,
                cum_inf,
                inflation_multiplier,
            )

            port_ret = _checked_simulation_arithmetic(
                f"portfolio return at month {t}",
                np.matmul,
                hist_ret[idx[:, transition_idx], :],
                weight_schedule[transition_idx],
            )
            adjusted_port_ret = _checked_simulation_arithmetic(
                f"dividend-tax adjusted portfolio return at month {t}",
                np.subtract,
                port_ret,
                div_drag_monthly,
            )
            adjusted_market_multiplier = _checked_simulation_arithmetic(
                f"dividend-tax adjusted market multiplier at month {t}",
                np.add,
                1.0,
                adjusted_port_ret,
            )
            wealth = _checked_simulation_arithmetic(
                f"market and dividend-tax wealth settlement at month {t}",
                np.multiply,
                wealth,
                adjusted_market_multiplier,
            )
            wealth = np.maximum(wealth, 0.0)

            if t % 12 == 0:
                wealth_after_flat_cost = _checked_simulation_arithmetic(
                    f"annual flat rebalance cost at month {t}",
                    np.subtract,
                    wealth,
                    cfg.order_cost,
                )
                wealth = np.maximum(wealth_after_flat_cost, 0.0)
                wealth = _checked_simulation_arithmetic(
                    f"annual percentage rebalance cost at month {t}",
                    np.multiply,
                    wealth,
                    1.0 - cfg.order_cost_pct,
                )

            phase = _get_phase_at_month(transition_idx, phases)

            if phase.monthly_contribution > 0:
                wealth = _checked_simulation_arithmetic(
                    f"external contribution at month {t}",
                    np.add,
                    wealth,
                    phase.monthly_contribution,
                )

            is_gk = phase.withdrawal_method == "guyton_klinger"
            if is_gk:
                if phase is not active_gk_phase:
                    gk_real_anchor.fill(0.0)
                    gk_initialized.fill(False)
                    active_gk_phase = phase
            elif active_gk_phase is not None:
                gk_real_anchor.fill(0.0)
                gk_initialized.fill(False)
                active_gk_phase = None
            has_withdrawal = _withdrawal_is_active(phase)
            if has_withdrawal:
                if is_gk:
                    gr = phase.guardrails
                    new_init = ~gk_initialized
                    if new_init.any():
                        real_wealth_at_T = transition_start_real_wealth[new_init]
                        annual_anchor = _checked_simulation_arithmetic(
                            f"Guyton-Klinger real withdrawal anchor at month {t}",
                            np.multiply,
                            gr.initial_rate,
                            real_wealth_at_T,
                        )
                        gk_real_anchor[new_init] = _checked_simulation_arithmetic(
                            f"Guyton-Klinger monthly withdrawal anchor at month {t}",
                            np.divide,
                            annual_anchor,
                            12.0,
                        )
                        gk_initialized[new_init] = True

                    phase_start_month = _phase_year_to_month(phase.start_year, f"phase {phase.name!r} start_year")
                    completed_phase_transitions = transition_idx - phase_start_month
                    if (
                        completed_phase_transitions > 0
                        and completed_phase_transitions % 12 == 0
                        and gk_initialized.any()
                    ):
                        decision_real_wealth = transition_start_real_wealth
                        upper = gr.initial_rate * (1.0 + gr.upper_guard_pct)
                        lower = gr.initial_rate * (1.0 - gr.lower_guard_pct)

                        years_remaining = (total_months - transition_idx) / 12.0
                        cuts_allowed = years_remaining > gr.no_cut_last_years

                        upper_breach = (
                            (gk_real_anchor > upper * decision_real_wealth / 12.0)
                            & gk_initialized
                            & (decision_real_wealth > 0)
                        )
                        lower_breach = (gk_real_anchor < lower * decision_real_wealth / 12.0) & gk_initialized
                        if cuts_allowed:
                            cut_anchor = _checked_simulation_arithmetic(
                                f"Guyton-Klinger upper-guard adjustment at month {t}",
                                np.multiply,
                                gk_real_anchor,
                                1.0 - gr.cut_pct,
                            )
                            gk_real_anchor = _checked_simulation_arithmetic(
                                f"Guyton-Klinger upper-guard selection at month {t}",
                                np.where,
                                upper_breach,
                                cut_anchor,
                                gk_real_anchor,
                            )
                        raised_anchor = _checked_simulation_arithmetic(
                            f"Guyton-Klinger lower-guard adjustment at month {t}",
                            np.multiply,
                            gk_real_anchor,
                            1.0 + gr.raise_pct,
                        )
                        gk_real_anchor = _checked_simulation_arithmetic(
                            f"Guyton-Klinger lower-guard selection at month {t}",
                            np.where,
                            lower_breach,
                            raised_anchor,
                            gk_real_anchor,
                        )

                    spending = _checked_simulation_arithmetic(
                        f"Guyton-Klinger nominal spending at month {t}",
                        np.multiply,
                        gk_real_anchor,
                        cum_inf,
                    )
                    denom = max(1.0 - effective_tax, 0.01)
                    gross = _checked_simulation_arithmetic(
                        f"Guyton-Klinger gross withdrawal at month {t}",
                        np.divide,
                        spending,
                        denom,
                    )
                elif phase.withdrawal_method == "fixed_real":
                    spending = _checked_simulation_arithmetic(
                        f"fixed-real nominal spending at month {t}",
                        np.multiply,
                        phase.monthly_withdrawal,
                        cum_inf,
                    )
                    denom = max(1.0 - effective_tax, 0.01)
                    gross = _checked_simulation_arithmetic(
                        f"fixed-real gross withdrawal at month {t}",
                        np.divide,
                        spending,
                        denom,
                    )
                else:
                    gross = _checked_simulation_arithmetic(
                        f"percentage-of-portfolio withdrawal at month {t}",
                        np.multiply,
                        wealth,
                        phase.withdrawal_rate / 12.0,
                    )

                wealth = _checked_simulation_arithmetic(
                    f"post-withdrawal wealth at month {t}",
                    np.subtract,
                    wealth,
                    gross,
                )

            wealth = np.maximum(wealth, 0.0)
            real_wealth = _checked_simulation_arithmetic(
                f"end-of-month real wealth at month {t}",
                np.divide,
                wealth,
                cum_inf,
            )
            if retire_month > 0 and t == retire_month:
                retirement_entry_real_wealth = real_wealth.copy()
            if t >= retire_month:
                ruin_mask |= real_wealth < 1.0
            if t == survival_retire_plus_30_month:
                cumulative_survival_retire_plus_30 = float(np.mean(~ruin_mask))
            if len(equity_targets):
                newly_crossed = (equity_first_cross < 0) & (real_wealth[:, None] >= equity_targets[None, :])
                equity_first_cross[newly_crossed] = t
            if len(withdrawal_portfolio_targets):
                newly_crossed = (withdrawal_first_cross < 0) & (
                    real_wealth[:, None] >= withdrawal_portfolio_targets[None, :]
                )
                withdrawal_first_cross[newly_crossed] = t
            if t <= display_months:
                real_wealth_paths[:, t] = real_wealth

        if cancel_check is not None:
            cancel_check()
        pct_levels = [5, 10, 25, 50, 75, 90, 95]
        percentile_rows = np.percentile(real_wealth_paths, pct_levels, axis=0)
        percentiles = {f"p{p}": row.tolist() for p, row in zip(pct_levels, percentile_rows, strict=True)}

        milestones = {"equity": {}, "withdrawal": {}}

        for target_idx, target in enumerate(cfg.milestones_equity):
            if cancel_check is not None:
                cancel_check()
            first_cross_all = equity_first_cross[:, target_idx]
            ever_reached = first_cross_all >= 0
            prob = float(np.mean(ever_reached))
            first_cross = first_cross_all[ever_reached]
            milestones["equity"][str(target)] = {
                "probability": prob,
                "never_pct": 1.0 - prob,
                "p90_months": int(np.percentile(first_cross, 10)) if len(first_cross) else None,
                "p50_months": int(np.percentile(first_cross, 50)) if len(first_cross) else None,
                "p10_months": int(np.percentile(first_cross, 90)) if len(first_cross) else None,
            }

        for target_idx, monthly_target in enumerate(cfg.milestones_withdrawal):
            if cancel_check is not None:
                cancel_check()
            portfolio_needed = monthly_target * cfg.withdrawal_multiplier
            first_cross_all = withdrawal_first_cross[:, target_idx]
            ever_reached = first_cross_all >= 0
            prob = float(np.mean(ever_reached))
            first_cross = first_cross_all[ever_reached]
            milestones["withdrawal"][str(monthly_target)] = {
                "probability": prob,
                "never_pct": 1.0 - prob,
                "portfolio_needed": portfolio_needed,
                "p90_months": int(np.percentile(first_cross, 10)) if len(first_cross) else None,
                "p50_months": int(np.percentile(first_cross, 50)) if len(first_cross) else None,
                "p10_months": int(np.percentile(first_cross, 90)) if len(first_cross) else None,
            }

        if cancel_check is not None:
            cancel_check()
        schedule_idx = np.minimum(np.arange(H), total_months - 1)
        hist_weights = weight_schedule[schedule_idx]
        weighted_historical_returns = _checked_simulation_arithmetic(
            "weighted historical portfolio return series",
            np.multiply,
            hist_ret,
            hist_weights,
        )
        port_monthly = _checked_simulation_arithmetic(
            "historical portfolio return series",
            np.sum,
            weighted_historical_returns,
            1,
        )
        historical_growth_multipliers = _checked_simulation_arithmetic(
            "historical portfolio growth multipliers",
            np.add,
            1.0,
            port_monthly,
        )
        cumulative = _checked_simulation_arithmetic(
            "historical portfolio cumulative growth",
            np.prod,
            historical_growth_multipliers,
        )
        n_years_hist = len(port_monthly) / 12.0
        total_cagr = (
            float(
                _checked_simulation_arithmetic(
                    "historical portfolio CAGR",
                    np.subtract,
                    _checked_simulation_arithmetic(
                        "historical portfolio annual growth multiplier",
                        np.power,
                        cumulative,
                        1.0 / n_years_hist,
                    ),
                    1.0,
                )
            )
            if n_years_hist > 0
            else 0.0
        )

        vuln_horizon_months = VULNERABILITY_HORIZON_MONTHS
        target_month = retire_month + vuln_horizon_months
        if 0 <= retire_month <= display_months:
            target_idx = min(target_month, display_months)
            vuln_horizon_actual = target_idx - retire_month
            vuln_clipped = target_month > display_months
        else:
            target_idx = None
            vuln_horizon_actual = None
            vuln_clipped = False
        if target_idx is not None and target_idx >= retire_month and np.isfinite(retirement_entry_real_wealth).all():
            vulnerability_progression = np.mean(
                real_wealth_paths[:, retire_month : target_idx + 1] < retirement_entry_real_wealth[:, np.newaxis],
                axis=0,
            ).tolist()
            vulnerability = vulnerability_progression[-1]
        else:
            vulnerability_progression = []
            vulnerability = None

        terminal_real_wealth = real_wealth_paths[:, -1]
        worst_path_idx = int(np.argmin(terminal_real_wealth))
        best_path_idx = int(np.argmax(terminal_real_wealth))

        phase_boundaries = [
            {
                "name": p.name,
                "start_month": _phase_year_to_month(p.start_year, f"phase {p.name!r} start_year"),
                "type": "withdrawal" if _withdrawal_is_active(p) else "saving",
            }
            for p in phases
        ]

        if cancel_check is not None:
            cancel_check()
        return {
            "percentiles": percentiles,
            "ruin_rate": float(np.mean(ruin_mask)),
            "survival": (real_wealth_paths >= 1.0).mean(axis=0).tolist(),
            "sample_paths": real_wealth_paths[sample_idx].tolist(),
            "extreme_paths": {
                "best": real_wealth_paths[best_path_idx].tolist(),
                "worst": real_wealth_paths[worst_path_idx].tolist(),
            },
            "months": list(range(display_points)),
            "history_months": H,
            "schema_version": 5,
            "history_start": str(self.nominal_returns.index[0].date()),
            "history_end": str(self.nominal_returns.index[-1].date()),
            "estimated_cpi_months": list(self.estimated_cpi_months),
            "retire_month": retire_month,
            "survival_retire_plus_30_month": survival_retire_plus_30_month,
            "cumulative_survival_retire_plus_30": cumulative_survival_retire_plus_30,
            "survival_retire_plus_30_clipped": (retire_month + 360 > display_months)
            if 0 <= retire_month <= display_months
            else False,
            "display_months": display_months,
            "n_simulations": cfg.n_simulations,
            "milestones": milestones,
            "total_cagr": round(total_cagr, 6),
            "phases": phase_boundaries,
            "vulnerability_score": vulnerability,
            "vulnerability_progression": vulnerability_progression,
            "vulnerability_horizon_months": vuln_horizon_months,
            "vulnerability_horizon_months_actual": vuln_horizon_actual,
            "vulnerability_horizon_clipped": vuln_clipped,
            "vulnerability_target_month": target_idx,
        }

    def _resolve_weight_list(self, wlist: list[TickerWeight]) -> np.ndarray:
        idx = {t: i for i, t in enumerate(self.tickers)}
        n = len(self.tickers)
        w = np.zeros(n)
        seen: set[str] = set()
        for tw in wlist:
            if tw.ticker not in idx:
                raise ValueError(f"'{tw.ticker}' not in loaded tickers {self.tickers}")
            if tw.ticker in seen:
                raise ValueError(f"Duplicate weight for {tw.ticker!r}; combine it into one allocation row")
            seen.add(tw.ticker)
            if not math.isfinite(tw.weight) or not 0.0 <= tw.weight <= 1.0:
                raise ValueError(f"long-only weight {tw.weight!r} for {tw.ticker!r} must be finite and between 0 and 1")
            w[idx[tw.ticker]] = tw.weight
        s = w.sum()
        if not math.isclose(float(s), 1.0, rel_tol=0.0, abs_tol=WEIGHT_SUM_TOLERANCE):
            raise ValueError(f"Weights must sum to 1.0 ± {WEIGHT_SUM_TOLERANCE:g}; got {s:.12g}")
        return w

    def _resolve_weights(self, glide: GlidePathConfig) -> tuple[np.ndarray, np.ndarray]:
        n = len(self.tickers)
        sw = self._resolve_weight_list(glide.start_weights) if glide.start_weights else np.ones(n) / n
        ew = self._resolve_weight_list(glide.end_weights) if glide.end_weights else np.ones(n) / n
        return sw, ew


if __name__ == "__main__":
    import sys
    import tempfile

    data_dir = sys.argv[1] if len(sys.argv) > 1 else None
    if data_dir is None:
        tmpdir = tempfile.mkdtemp()
        smoke_seed = 42
        np.random.seed(smoke_seed)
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
            ticker_path = market_downloads._ticker_csv_write_path(tmpdir, tkr, "yfinance")
            pd.DataFrame(
                {"Date": dates, "Close": close, "Adj Close": adj_close, "Dividends": close * dividend_returns}
            ).to_csv(ticker_path, index=False)
            market_downloads._write_ticker_manifest(
                ticker_path, tkr, "yfinance", market_downloads.STRATEGY_HISTORY_START, "USD"
            )
        cpi_vals = 100 * np.cumprod(1 + np.random.normal(0.025 / 12, 0.002, n))
        pd.DataFrame({"Date": dates, "CPI": cpi_vals}).to_csv(
            market_downloads._inflation_csv_write_path(tmpdir), index=False
        )
        data_dir = tmpdir
    else:
        smoke_seed = 42

    cfg = SimulationConfig(
        initial_wealth=600_000,
        simulation_years=50,
        display_years=35,
        n_simulations=300,
        block_min_months=6,
        block_max_months=24,
        glide=GlidePathConfig(
            start_weights=[TickerWeight("SPY", 0.6), TickerWeight("GLD", 0.2), TickerWeight("EFA", 0.2)],
            end_weights=[TickerWeight("SPY", 0.6), TickerWeight("GLD", 0.2), TickerWeight("EFA", 0.2)],
            glide_years=0,
        ),
        savings=GoalSavings(monthly_contribution=2000, start_year=0),
        retirement=GoalRetirement(withdrawal_method="fixed_real", monthly_withdrawal=3000, start_year=10),
        tax=TaxConfig(capital_gains_rate=0.2638, dividend_rate=0.2638, dividend_yield_estimate=0.02),
        order_cost=10.0,
        order_cost_pct=0.001,
    )
    engine = MonteCarloEngine(data_dir)
    engine.load(["SPY", "GLD", "EFA"])
    r = engine.run(cfg, seed=smoke_seed)
    p = r["percentiles"]
    final = len(p["p50"]) - 1
    print(f"Ruin rate: {r['ruin_rate']:.2%}")
    print(f"P10/P50/P90 final: ${p['p10'][final]:,.0f} / ${p['p50'][final]:,.0f} / ${p['p90'][final]:,.0f}")
    print(f"Sample paths: {len(r['sample_paths'])} paths")
    assert p["p90"][final] >= p["p50"][final] >= p["p10"][final]
    print("OK")
