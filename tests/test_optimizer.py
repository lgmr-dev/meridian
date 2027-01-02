import json
import runpy
import sys
import tempfile
import types
import urllib.request
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from server.features.retirement.engine import generate_bootstrap_index_matrix
from server.features.strategy.backtest import _simulate_portfolio, sortino_ratio
from server.features.strategy.optimizer import (
    AssetConstraint,
    AssetGroup,
    BLView,
    OptimizerConfig,
    PortfolioOptimizer,
    _apply_black_litterman,
    _compute_cml,
    _compute_frontier,
    _corr_distance,
    _empirical_cvar,
    _forward_projection,
    _hrp_weights,
    _hrp_weights_grouped,
    _joint_weight_uncertainty,
    _leverage_line_search,
    _optimize_fixed_gross_sharpe,
    _optimize_single,
    _shrink_returns,
    _validate_covariance,
    _weights_are_feasible,
)
from server.platform.market_data.downloads import _write_ticker_manifest


def _run_optimizer(engine, cfg):
    for msg in engine.run(cfg):
        if msg.get("type") == "result":
            return msg["data"]
    raise RuntimeError("PortfolioOptimizer.run() did not yield a result")


def test_module_smoke_is_reproducible_complete_and_offline(monkeypatch, tmp_path, capsys):
    def fail_provider(*_args, **_kwargs):
        raise AssertionError("Optimizer smoke attempted live provider acquisition")

    fake_yfinance = types.ModuleType("yfinance")
    fake_yfinance.download = fail_provider
    fake_yfinance.Ticker = fail_provider
    fake_reader = types.ModuleType("pandas_datareader.data")
    fake_reader.DataReader = fail_provider
    fake_reader_package = types.ModuleType("pandas_datareader")
    fake_reader_package.__path__ = []
    fake_reader_package.data = fake_reader
    monkeypatch.setitem(sys.modules, "yfinance", fake_yfinance)
    monkeypatch.setitem(sys.modules, "pandas_datareader", fake_reader_package)
    monkeypatch.setitem(sys.modules, "pandas_datareader.data", fake_reader)
    monkeypatch.setattr(urllib.request, "urlopen", fail_provider)

    run_dirs = [tmp_path / "first", tmp_path / "second"]
    for run_dir in run_dirs:
        run_dir.mkdir()
    run_dir_iter = iter(run_dirs)
    monkeypatch.setattr(tempfile, "mkdtemp", lambda: str(next(run_dir_iter)))
    optimizer_path = Path(__file__).parents[1] / "server" / "features" / "strategy" / "optimizer.py"
    monkeypatch.setattr(sys, "argv", [str(optimizer_path)])

    runpy.run_path(str(optimizer_path), run_name="__main__")
    first_output = capsys.readouterr().out
    runpy.run_path(str(optimizer_path), run_name="__main__")
    second_output = capsys.readouterr().out

    assert first_output == second_output
    assert first_output.rstrip().endswith("OK")
    for run_dir in run_dirs:
        for ticker in ("SPY", "GLD", "EFA"):
            csv_path = run_dir / "cache" / "yahoo" / f"{ticker}.csv"
            manifest = json.loads(Path(f"{csv_path}.manifest.json").read_text(encoding="utf-8"))
            assert list(pd.read_csv(csv_path).columns) == ["Date", "Close", "Adj Close", "Dividends"]
            assert manifest["schema_version"] == 2
            assert manifest["ticker"] == ticker
            assert manifest["data_source"] == "yfinance"
            assert manifest["requested_start"] == "1990-01-01"
            assert manifest["price_currency"] == "USD"
        assert (run_dir / "cache" / "inflation" / "inflation.csv").is_file()


def _write_price_csvs(data_dir, tickers: list[str], monthly_returns: np.ndarray) -> None:
    dates = pd.date_range("2010-01-31", periods=monthly_returns.shape[0] + 1, freq="ME")
    for i, ticker in enumerate(tickers):
        prices = 100.0 * np.cumprod(np.concatenate([[1.0], 1.0 + monthly_returns[:, i]]))
        ticker_path = data_dir / f"{ticker}.csv"
        pd.DataFrame({"Date": dates, "Close": prices, "Adj Close": prices, "Dividends": 0.0}).to_csv(
            ticker_path,
            index=False,
        )
        _write_ticker_manifest(str(ticker_path), ticker, "yfinance", "2010-01-01", "USD")
    pd.DataFrame({"Date": dates, "CPI": np.full(len(dates), 100.0)}).to_csv(data_dir / "inflation.csv", index=False)


def _write_monthly_prices(data_dir, ticker: str, start: str, monthly_returns: np.ndarray) -> None:
    dates = pd.date_range(start, periods=len(monthly_returns) + 1, freq="ME")
    prices = 100.0 * np.cumprod(np.concatenate([[1.0], 1.0 + monthly_returns]))
    ticker_path = data_dir / f"{ticker}.csv"
    pd.DataFrame({"Date": dates, "Close": prices, "Adj Close": prices, "Dividends": 0.0}).to_csv(
        ticker_path,
        index=False,
    )
    _write_ticker_manifest(str(ticker_path), ticker, "yfinance", start, "USD")


def _assert_joint_uncertainty_scenarios(
    result: dict,
    tickers: list[str],
    *,
    exact_group_indices: list[int],
    exact_group_budget: float,
    gross_range: tuple[float, float],
) -> list[np.ndarray]:
    recommended = np.array([result["optimal_weights"][ticker]["weight"] for ticker in tickers])
    recommended_gross = float(np.sum(np.abs(recommended)))
    assert gross_range[0] - 2e-6 <= recommended_gross <= gross_range[1] + 2e-6
    assert np.sum(recommended[exact_group_indices]) == pytest.approx(exact_group_budget, abs=2e-6)

    uncertainty = result["weight_uncertainty"]
    assert uncertainty["method"] == "observed_bootstrap_portfolios_by_pc1_score"
    assert 0.0 <= uncertainty["pc1_explained_variance_ratio"] <= 1.0
    mapping = {
        "pc1_p10": "p10",
        "pc1_median": "median",
        "pc1_p90": "p90",
    }
    vectors = []
    for scenario_name, legacy_field in mapping.items():
        scenario = uncertainty["scenarios"][scenario_name]
        assert scenario["legacy_field"] == legacy_field
        vector = np.array([scenario["weights"][ticker] for ticker in tickers])
        vectors.append(vector)
        assert np.all(np.isfinite(vector))
        assert np.all(vector >= -1e-10)
        gross = float(np.sum(np.abs(vector)))
        assert gross_range[0] - 2e-6 <= gross <= gross_range[1] + 2e-6
        assert scenario["gross_exposure"] == pytest.approx(gross, abs=1e-12)
        assert np.sum(vector[exact_group_indices]) == pytest.approx(exact_group_budget, abs=2e-6)
        for i, ticker in enumerate(tickers):
            assert result["optimal_weights"][ticker][legacy_field] == vector[i]
    return vectors


def _assert_cml_points_feasible(
    cml: dict,
    mean_ret: np.ndarray,
    cov: np.ndarray,
    bounds: list[tuple[float, float]],
    rf: float,
    max_leverage: float,
    borrow_rate: float,
    groups: list[AssetGroup] | None = None,
    ticker_list: list[str] | None = None,
) -> list[np.ndarray]:
    tangency_weights = np.array([cml["tangency"]["weights"][str(i)] for i in range(len(mean_ret))])
    tangency_leverage = float(np.sum(tangency_weights))
    assert cml["tangency"]["leverage"] == pytest.approx(tangency_leverage, abs=1e-12)
    assert _weights_are_feasible(
        tangency_weights,
        bounds,
        groups,
        ticker_list,
        gross_range=(tangency_leverage, tangency_leverage),
        tolerance=2e-6,
    )
    tangency_return = float(tangency_weights @ mean_ret)
    if tangency_leverage <= 1.0:
        tangency_return += (1.0 - tangency_leverage) * rf
    else:
        tangency_return -= (tangency_leverage - 1.0) * borrow_rate
    assert cml["tangency"]["return"] == pytest.approx(tangency_return, abs=5e-7)
    assert cml["tangency"]["risk"] == pytest.approx(
        float(np.sqrt(tangency_weights @ cov @ tangency_weights)),
        abs=5e-7,
    )
    vectors = []
    for point in cml["cml_points"]:
        weights = np.array([point["weights"][str(i)] for i in range(len(mean_ret))])
        leverage = float(np.sum(weights))
        vectors.append(weights)
        assert point["leverage"] == pytest.approx(leverage, abs=1e-12)
        assert _weights_are_feasible(
            weights,
            bounds,
            groups,
            ticker_list,
            gross_range=(0.0, max_leverage),
            tolerance=2e-6,
        )
        expected_return = float(weights @ mean_ret)
        if leverage <= 1.0:
            expected_return += (1.0 - leverage) * rf
        else:
            expected_return -= (leverage - 1.0) * borrow_rate
        expected_risk = float(np.sqrt(weights @ cov @ weights))
        assert point["return"] == pytest.approx(expected_return, abs=5e-7)
        assert point["risk"] == pytest.approx(expected_risk, abs=5e-7)
    return vectors


def _assert_two_asset_envelope_not_grid_dominated(
    cml: dict,
    mean_ret: np.ndarray,
    cov: np.ndarray,
    rf: float,
    borrow_rate: float,
    max_leverage: float,
    bounds: list[tuple[float, float]] | None = None,
    groups: list[AssetGroup] | None = None,
    ticker_list: list[str] | None = None,
    grid_size: int = 1201,
) -> None:
    bounds = bounds or [(0.0, max_leverage)] * 2
    axis = np.linspace(0.0, max_leverage, grid_size)
    first, second = np.meshgrid(axis, axis, indexing="ij")
    gross = first + second
    feasible = gross <= max_leverage + 1e-12
    feasible &= (first >= bounds[0][0] - 1e-12) & (first <= bounds[0][1] + 1e-12)
    feasible &= (second >= bounds[1][0] - 1e-12) & (second <= bounds[1][1] + 1e-12)
    if groups:
        assert ticker_list is not None
        ticker_to_index = {ticker: index for index, ticker in enumerate(ticker_list)}
        component_grids = (first, second)
        for group in groups:
            group_total = sum(component_grids[ticker_to_index[ticker]] for ticker in group.tickers)
            if group.min_weight > 0.0:
                feasible &= group_total >= group.min_weight - 1e-12
            if group.max_weight != 1.0:
                feasible &= group_total <= group.max_weight + 1e-12
            if group.budget > 0.0:
                feasible &= np.abs(group_total - group.budget) <= 1e-12
    weights = np.column_stack((first[feasible], second[feasible]))
    assert len(weights) > 0
    gross = gross[feasible]
    returns = weights @ mean_ret
    returns += np.where(gross <= 1.0, (1.0 - gross) * rf, -(gross - 1.0) * borrow_rate)
    risks = np.sqrt(np.einsum("ij,jk,ik->i", weights, cov, weights))

    for point in cml["cml_points"]:
        point_weights = np.array([point["weights"]["0"], point["weights"]["1"]])
        point_gross = float(point_weights.sum())
        point_return = float(point_weights @ mean_ret)
        point_return += (1.0 - point_gross) * rf if point_gross <= 1.0 else -(point_gross - 1.0) * borrow_rate
        point_risk = float(np.sqrt(point_weights @ cov @ point_weights))
        weakly_better = (returns >= point_return - 2e-6) & (risks <= point_risk + 2e-6)
        strictly_better = (returns > point_return + 2e-4) | (risks < point_risk - 2e-4)
        assert not np.any(weakly_better & strictly_better), point


def _multiasset_exhaustive_budget_case():
    tickers = [f"T{i}" for i in range(6)]
    budgets = (1.0592305369982882, 0.19497228171142925)
    max_leverage = 1.3044625134105885
    groups = [
        AssetGroup(name="First", tickers=tickers[:3], budget=budgets[0]),
        AssetGroup(name="Second", tickers=tickers[3:], budget=budgets[1]),
    ]
    mean_ret = np.array([0.12, 0.10, 0.08, 0.07, 0.06, 0.05])
    cov = np.diag([0.04, 0.035, 0.03, 0.025, 0.02, 0.015])
    bounds = [(0.0, max_leverage)] * len(tickers)
    return mean_ret, cov, bounds, groups, tickers, budgets, max_leverage


def _fixed_weight_dependent_group_case():
    sample = np.random.default_rng(123).normal(0.005, 0.04, (120, 3))
    bounds = [(0.2, 0.2), (0.0, 1.0), (0.0, 1.0)]
    groups = [AssetGroup(name="Rest", tickers=["B", "C"], min_weight=0.8, max_weight=0.8)]
    return sample, sample.mean(axis=0) * 12, np.cov(sample, rowvar=False) * 12, bounds, groups, ["A", "B", "C"]


def _objective_score(objective, candidate, sample, mean_ret, cov):
    if objective == "sharpe":
        return float((candidate @ mean_ret - 0.04) / np.sqrt(candidate @ cov @ candidate))
    if objective == "sortino":
        return sortino_ratio(sample @ candidate, annualize=True)
    return float(np.mean(np.log(1.0 + sample @ candidate)))


class TestOptimizeSingle:
    @pytest.fixture
    def simple_assets(self):
        mean_ret = np.array([0.10, 0.05, 0.08])
        cov = np.array(
            [
                [0.04, 0.01, 0.015],
                [0.01, 0.02, 0.005],
                [0.015, 0.005, 0.03],
            ]
        )
        bounds = [(0.0, 1.0)] * 3
        return mean_ret, cov, bounds

    def test_sharpe_weights_sum_to_one_within_bounds(self, simple_assets):
        mean_ret, cov, bounds = simple_assets
        w = _optimize_single(mean_ret, cov, 0.04, bounds, "sharpe")
        assert w is not None
        assert abs(np.sum(w) - 1.0) < 1e-6
        assert np.all(w >= -1e-8)
        assert np.all(w <= 1.0 + 1e-8)

    def test_sharpe_rejects_cash_dominated_solution_in_every_gross_path(self):
        mean_ret = np.array([0.02, 0.03])
        cov = np.diag([0.09, 0.01])
        bounds = [(0.0, 1.5)] * 2

        assert _optimize_single(mean_ret, cov, 0.04, bounds, "sharpe") is None
        assert (
            _optimize_single(
                np.array([0.02]),
                np.array([[0.09]]),
                0.04,
                [(0.0, 1.5)],
                "sharpe",
            )
            is None
        )
        assert (
            _optimize_single(
                mean_ret,
                cov,
                0.04,
                bounds,
                "sharpe",
                leverage_range=(1.2, 1.2),
                borrow_rate=0.10,
            )
            is None
        )
        assert (
            _optimize_single(
                mean_ret,
                cov,
                0.04,
                bounds,
                "sharpe",
                leverage_range=(1.0, 1.5),
                borrow_rate=0.10,
            )
            is None
        )

    def test_sortino_weights_sum_to_one(self, simple_assets):
        mean_ret, cov, bounds = simple_assets
        rng = np.random.default_rng(42)
        returns_matrix = rng.multivariate_normal(mean_ret / 12, cov / 12, size=120)
        w = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds,
            "sortino",
            returns_matrix=returns_matrix,
        )
        assert w is not None
        assert abs(np.sum(w) - 1.0) < 1e-6

    def test_sortino_regression(self, simple_assets):
        mean_ret, cov, bounds = simple_assets
        rng = np.random.default_rng(42)
        returns_matrix = rng.multivariate_normal(mean_ret / 12, cov / 12, size=120)
        w = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds,
            "sortino",
            returns_matrix=returns_matrix,
        )
        assert w is not None
        port_ret = w @ mean_ret
        assert port_ret > 0.04

    def test_sortino_objective_uses_mar_zero_not_risk_free(self, simple_assets):
        mean_ret, cov, bounds = simple_assets
        rng = np.random.default_rng(123)
        returns_matrix = rng.multivariate_normal(mean_ret / 12, cov / 12, size=120)
        w_rf0 = _optimize_single(mean_ret, cov, 0.0, bounds, "sortino", returns_matrix=returns_matrix)
        w_rf10 = _optimize_single(mean_ret, cov, 0.10, bounds, "sortino", returns_matrix=returns_matrix)
        assert w_rf0 is not None and w_rf10 is not None
        np.testing.assert_allclose(w_rf0, w_rf10, atol=1e-8)

    def test_sortino_does_not_claim_convergence_when_downside_is_zero(self, simple_assets):
        mean_ret, cov, bounds = simple_assets
        all_positive = np.full((24, 3), 0.01)
        assert (
            _optimize_single(
                mean_ret,
                cov,
                0.0,
                bounds,
                "sortino",
                returns_matrix=all_positive,
            )
            is None
        )

    def test_group_constraints(self, simple_assets):
        mean_ret, cov, bounds = simple_assets
        groups = [
            AssetGroup(name="Equity", tickers=["A", "C"], min_weight=0.3, max_weight=0.7),
        ]
        ticker_list = ["A", "B", "C"]
        w = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds,
            "sharpe",
            groups=groups,
            ticker_list=ticker_list,
        )
        assert w is not None
        group_weight = w[0] + w[2]
        assert group_weight >= 0.3 - 1e-6
        assert group_weight <= 0.7 + 1e-6

    def test_group_budget_is_exact_mvo_target(self, simple_assets):
        mean_ret, cov, bounds = simple_assets
        groups = [AssetGroup(name="Equity", tickers=["A"], budget=0.30)]
        w = _optimize_single(
            mean_ret,
            cov,
            0.0,
            bounds,
            "sharpe",
            groups=groups,
            ticker_list=["A", "B", "C"],
        )
        assert w is not None
        assert w[0] == pytest.approx(0.30, abs=1e-6)

    def test_leveraged_sharpe_with_absolute_budget_optimizes_final_weights(self):
        mean_ret = np.array([0.04, 0.20])
        cov = np.diag([0.04, 0.01])
        groups = [
            AssetGroup(name="Exact A", tickers=["A"], budget=0.50),
            AssetGroup(name="Auto B", tickers=["B"], budget=0.0),
        ]

        weights = _optimize_single(
            mean_ret,
            cov,
            0.0,
            [(0.0, 0.50), (0.0, 1.0)],
            "sharpe",
            groups=groups,
            ticker_list=["A", "B"],
            leverage_range=(1.0, 1.5),
            borrow_rate=0.01,
        )

        assert weights is not None
        np.testing.assert_allclose(weights, [0.50, 1.0], atol=1e-6)
        unleveraged = np.array([0.50, 0.50])

        def net_sharpe(candidate):
            borrow_cost = max(float(candidate.sum()) - 1.0, 0.0) * 0.01
            return float((candidate @ mean_ret - borrow_cost) / np.sqrt(candidate @ cov @ candidate))

        assert net_sharpe(weights) > net_sharpe(unleveraged)

    @pytest.mark.parametrize("collapsed", [True, False], ids=["collapsed-domain", "noncollapsed-domain"])
    def test_final_space_exhaustive_multiasset_budgets_have_independent_constraint_rows(self, collapsed):
        mean_ret, cov, bounds, groups, tickers, budgets, max_leverage = _multiasset_exhaustive_budget_case()
        target_gross = sum(budgets)
        leverage_range = (target_gross, target_gross) if collapsed else (1.0, max_leverage)

        weights = _optimize_single(
            mean_ret,
            cov,
            0.02,
            bounds,
            "sharpe",
            groups=groups,
            ticker_list=tickers,
            leverage_range=leverage_range,
            borrow_rate=0.01,
        )

        assert weights is not None
        assert weights.sum() == pytest.approx(target_gross, abs=2e-7)
        assert weights[:3].sum() == pytest.approx(budgets[0], abs=2e-7)
        assert weights[3:].sum() == pytest.approx(budgets[1], abs=2e-7)

    @pytest.mark.parametrize("objective", ["sharpe", "sortino", "kelly"])
    def test_fixed_weight_with_dependent_group_equality_is_optimized(self, objective):
        sample, mean_ret, cov, bounds, groups, tickers = _fixed_weight_dependent_group_case()

        weights = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds,
            objective,
            returns_matrix=sample,
            groups=groups,
            ticker_list=tickers,
            leverage_range=(1.0, 1.0),
        )

        assert weights is not None
        assert _weights_are_feasible(weights, bounds, groups, tickers, gross_range=(1.0, 1.0))

        segment = [np.array([0.2, x, 0.8 - x]) for x in np.linspace(0.0, 0.8, 8001)]
        best = max(_objective_score(objective, candidate, sample, mean_ret, cov) for candidate in segment)
        assert _objective_score(objective, weights, sample, mean_ret, cov) >= best - 1e-9

    def test_fixed_weight_with_forcing_single_asset_caps_returns_the_forced_point(self):
        rng = np.random.default_rng(117)
        rng.integers(3, 8)
        n = 3
        gross = float(rng.choice([1.0, 1.5, 2.0]))
        fixed = float(rng.uniform(0.0, 0.8))
        caps = rng.dirichlet(np.full(n - 1, 0.5)) * (gross - fixed)
        mean_ret = rng.normal(0.07, 0.1, n)
        a = rng.normal(size=(n, n))
        cov = a @ a.T * 0.005 + np.eye(n) * 0.0001
        bounds = [(fixed, fixed)] + [(0.0, gross)] * (n - 1)
        groups = [AssetGroup(name=t, tickers=[t], max_weight=float(cap)) for t, cap in zip("BC", caps, strict=True)]

        weights = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds,
            "sharpe",
            groups=groups,
            ticker_list=list("ABC"),
            leverage_range=(gross, gross),
            borrow_rate=0.08,
        )

        assert weights is not None
        np.testing.assert_allclose(weights, [fixed, *caps], rtol=0.0, atol=1e-12)
        assert _weights_are_feasible(weights, bounds, groups, list("ABC"), gross_range=(gross, gross))

    def test_leveraged_sharpe_with_fixed_weight_and_exact_budget_reaches_the_grid_optimum(self):
        mean_ret = np.array([0.02, 0.11, 0.09])
        cov = np.array([[0.09, 0.0, 0.0], [0.0, 0.0225, 0.004], [0.0, 0.004, 0.0144]])
        bounds = [(0.3, 0.3), (0.0, 1.5), (0.0, 1.5)]
        groups = [AssetGroup(name="Rest", tickers=["B", "C"], min_weight=0.7, max_weight=0.7)]

        weights = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds,
            "sharpe",
            groups=groups,
            ticker_list=["A", "B", "C"],
            leverage_range=(1.0, 1.5),
            borrow_rate=0.06,
        )

        assert weights is not None
        assert _weights_are_feasible(weights, bounds, groups, ["A", "B", "C"], gross_range=(1.0, 1.5))
        b = np.linspace(0.0, 0.7, 7001)
        grid = np.column_stack((np.full(b.size, 0.3), b, 0.7 - b))

        def net_sharpe(candidates):
            gross = candidates.sum(axis=1)
            excess = candidates @ mean_ret - np.where(gross <= 1.0, gross * 0.04, 0.04 + (gross - 1.0) * 0.06)
            return excess / np.sqrt(np.einsum("ij,jk,ik->i", candidates, cov, candidates))

        assert net_sharpe(weights[None, :])[0] >= net_sharpe(grid).max() - 1e-9

    def test_sortino_with_jointly_forced_weights_reaches_the_grid_optimum(self):
        sample = np.random.default_rng(66).normal(0.005, 0.04, (120, 4))
        bounds = [(0.0, 0.2), (0.0, 0.2), (0.0, 1.0), (0.0, 1.0)]
        groups = [AssetGroup(name="CD", tickers=["C", "D"], max_weight=0.6)]

        weights = _optimize_single(
            sample.mean(axis=0) * 12,
            np.cov(sample, rowvar=False) * 12,
            0.04,
            bounds,
            "sortino",
            returns_matrix=sample,
            groups=groups,
            ticker_list=list("ABCD"),
            leverage_range=(1.0, 1.0),
        )

        assert weights is not None
        assert _weights_are_feasible(weights, bounds, groups, list("ABCD"), gross_range=(1.0, 1.0))
        c = np.linspace(0.0, 0.6, 60001)
        grid = np.column_stack((np.full(c.size, 0.2), np.full(c.size, 0.2), c, 0.6 - c))
        grid_best = max(sortino_ratio(sample @ candidate, annualize=True) for candidate in grid)
        assert sortino_ratio(sample @ weights, annualize=True) >= grid_best - 1e-9

    def test_leveraged_sortino_reaches_the_grid_optimum_at_the_borrowing_kink(self):
        sample = np.random.default_rng(0).normal(0.006, 0.04, (120, 3))
        bounds = [(0.0, 0.6)] * 3

        weights = _optimize_single(
            sample.mean(axis=0) * 12,
            np.cov(sample, rowvar=False) * 12,
            0.04,
            bounds,
            "sortino",
            returns_matrix=sample,
            leverage_range=(1.0, 1.5),
            borrow_rate=0.08,
        )

        def financed_sortino(candidate):
            return sortino_ratio(sample @ candidate - max(candidate.sum() - 1.0, 0.0) * 0.08 / 12, annualize=True)

        assert weights is not None
        assert _weights_are_feasible(weights, bounds, None, None, gross_range=(1.0, 1.5))
        axis = np.linspace(0.0, 0.6, 61)
        grid = np.stack(np.meshgrid(axis, axis, axis), axis=-1).reshape(-1, 3)
        grid = grid[(grid.sum(axis=1) >= 1.0 - 1e-12) & (grid.sum(axis=1) <= 1.5 + 1e-12)]
        grid_best = max(financed_sortino(candidate) for candidate in grid)
        assert financed_sortino(weights) >= grid_best - 1e-9

    def test_sortino_with_a_small_loss_in_every_allocation_stays_finite(self):
        sample = np.array([[0.01, 0.02], [0.02, 0.01], [-5e-8, -5e-8]])

        weights = _optimize_single(
            sample.mean(axis=0) * 12, np.cov(sample, rowvar=False) * 12, 0.04, [(0.0, 1.0)] * 2, "sortino", sample
        )

        assert weights is not None
        assert sortino_ratio(sample @ weights) == pytest.approx(sortino_ratio(sample @ [0.5, 0.5]), rel=1e-12)

    def test_sortino_with_tiny_returns_keeps_the_mean_row(self):
        sample = 1e-7 * np.array([[0.01, 0.02], [0.02, 0.01], [-0.005, -0.02]])

        weights = _optimize_single(sample.mean(axis=0) * 12, np.eye(2), 0.04, [(0.0, 2.0)] * 2, "sortino", sample)

        assert weights is not None
        np.testing.assert_allclose(weights, [1.0, 0.0], atol=1e-6)

    def test_sortino_with_an_allocation_without_downside_is_unavailable(self):
        rng = np.random.default_rng(278)
        sample = rng.normal(0.006, 0.04, (24, 3))
        sample[:, 2] = np.abs(rng.normal(0.002, 0.0005, 24))

        weights = _optimize_single(
            sample.mean(axis=0) * 12, np.cov(sample, rowvar=False) * 12, 0.04, [(0.0, 1.0)] * 3, "sortino", sample
        )

        assert weights is None

    def test_leveraged_sortino_with_its_optimum_at_gross_one_returns_it(self):
        rng = np.random.default_rng(20)
        sample = rng.normal(0.006, 0.04, (24, 2))
        sample[:, 1] = np.abs(rng.normal(0.002, 0.0005, 24))

        def solve(leverage_range):
            return _optimize_single(
                sample.mean(axis=0) * 12,
                np.cov(sample, rowvar=False) * 12,
                0.04,
                [(0.0, 0.975)] * 2,
                "sortino",
                sample,
                leverage_range=leverage_range,
                borrow_rate=0.03,
            )

        weights = solve((1.0, 1.5))

        assert weights is not None
        np.testing.assert_allclose(weights, solve(None), atol=1e-6)

    def test_fixed_weight_alone_with_leveraged_sortino_reaches_the_grid_optimum(self):
        sample = np.random.default_rng(91).normal(0.006, 0.04, (120, 3))

        weights = _optimize_single(
            np.mean(sample, axis=0) * 12,
            np.cov(sample, rowvar=False) * 12,
            0.04,
            [(0.2, 0.2), (0.0, 1.5), (0.0, 1.5)],
            "sortino",
            returns_matrix=sample,
            leverage_range=(1.0, 1.5),
            borrow_rate=0.08,
        )

        assert weights is not None
        assert _weights_are_feasible(weights, [(0.2, 0.2), (0.0, 1.5), (0.0, 1.5)], None, None, gross_range=(1.0, 1.5))
        b, c = np.meshgrid(np.linspace(0.0, 1.3, 651), np.linspace(0.0, 1.3, 651))
        grid = np.column_stack((np.full(b.size, 0.2), b.ravel(), c.ravel()))
        grid = grid[(grid.sum(axis=1) >= 1.0) & (grid.sum(axis=1) <= 1.5)]
        net = grid @ sample.T - np.maximum(grid.sum(axis=1) - 1.0, 0.0)[:, None] * 0.08 / 12
        grid_best = np.max(net.mean(axis=1) / np.sqrt(np.mean(np.minimum(net, 0.0) ** 2, axis=1)) * np.sqrt(12))
        score = sortino_ratio(sample @ weights - max(weights.sum() - 1.0, 0.0) * 0.08 / 12, annualize=True)
        assert score >= grid_best - 1e-9

    @pytest.mark.parametrize("objective", ["sharpe", "sortino", "kelly"])
    def test_weight_that_exact_budgets_determine_on_its_bound_is_optimized(self, objective):
        sample = np.random.default_rng(9).normal(0.006, 0.04, (120, 4))
        mean_ret, cov = sample.mean(axis=0) * 12, np.cov(sample, rowvar=False) * 12
        bounds = [(0.0, 1.0)] * 4
        tickers = ["T0", "T1", "T2", "T3"]
        groups = [
            AssetGroup(name="Pair", tickers=["T1", "T2"], budget=0.45),
            AssetGroup(name="Single", tickers=["T3"], budget=0.55),
        ]

        weights = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds,
            objective,
            returns_matrix=sample,
            groups=groups,
            ticker_list=tickers,
            leverage_range=(1.0, 1.0),
        )

        assert weights is not None
        assert _weights_are_feasible(weights, bounds, groups, tickers, gross_range=(1.0, 1.0))
        segment = [np.array([0.0, x, 0.45 - x, 0.55]) for x in np.linspace(0.0, 0.45, 4501)]
        best = max(_objective_score(objective, candidate, sample, mean_ret, cov) for candidate in segment)
        assert _objective_score(objective, weights, sample, mean_ret, cov) >= best - 1e-9

    @pytest.mark.parametrize(
        "group",
        [
            AssetGroup(name="All", tickers=["A", "B", "C"], min_weight=1.0 - 5e-10),
            AssetGroup(name="All", tickers=["A", "B", "C"], max_weight=1.0 + 5e-10),
        ],
        ids=["minimum", "maximum"],
    )
    def test_strictly_slack_whole_portfolio_row_keeps_the_kelly_solution(self, group):
        sample = np.random.default_rng(123).normal(0.005, 0.04, (120, 3))
        mean_ret, cov = sample.mean(axis=0) * 12, np.cov(sample, rowvar=False) * 12
        arguments = dict(returns_matrix=sample, ticker_list=["A", "B", "C"], leverage_range=(1.0, 1.0))

        weights = _optimize_single(mean_ret, cov, 0.04, [(0.0, 1.0)] * 3, "kelly", groups=[group], **arguments)
        ungrouped = _optimize_single(mean_ret, cov, 0.04, [(0.0, 1.0)] * 3, "kelly", **arguments)

        assert weights is not None
        np.testing.assert_array_equal(weights, ungrouped)

    def test_explicit_group_cap_above_one_is_binding_for_single_asset(self):
        returns_matrix = np.full((120, 1), 0.02)
        weights = _optimize_single(
            np.array([0.24]),
            np.array([[0.001]]),
            0.0,
            [(0.0, 1.50)],
            "kelly",
            returns_matrix=returns_matrix,
            groups=[AssetGroup(name="Capped", tickers=["A"], max_weight=1.20)],
            ticker_list=["A"],
            leverage_range=(1.0, 1.50),
            borrow_rate=0.03,
        )

        assert weights is not None
        assert weights[0] == pytest.approx(1.20, abs=1e-10)

    def test_feasibility_checker_honors_group_cap_above_one(self):
        groups = [AssetGroup(name="Capped", tickers=["A", "B"], max_weight=1.20)]
        assert _weights_are_feasible(
            np.array([0.70, 0.50]),
            [(0.0, 1.50), (0.0, 1.50)],
            groups,
            ["A", "B"],
            gross_range=(1.0, 1.50),
        )
        assert not _weights_are_feasible(
            np.array([0.70, 0.60]),
            [(0.0, 1.50), (0.0, 1.50)],
            groups,
            ["A", "B"],
            gross_range=(1.0, 1.50),
        )

    def test_single_asset_returns_100pct_without_corr_crash(self):
        w = _optimize_single(
            np.array([0.08]),
            np.array([[0.04]]),
            0.02,
            [(0.0, 1.0)],
            "sharpe",
        )
        np.testing.assert_allclose(w, np.array([1.0]))
        corr, dist = _corr_distance(np.corrcoef(np.array([[0.01], [0.02], [0.03]]), rowvar=False), 1)
        np.testing.assert_allclose(corr, [[1.0]])
        np.testing.assert_allclose(dist, [[0.0]])

    def test_tight_bounds(self):
        mean_ret = np.array([0.10, 0.05, 0.08])
        cov = np.eye(3) * 0.04
        bounds = [(0.5, 0.5), (0.3, 0.3), (0.2, 0.2)]
        w = _optimize_single(mean_ret, cov, 0.04, bounds, "sharpe")
        assert w is not None
        np.testing.assert_allclose(w, [0.5, 0.3, 0.2], atol=1e-4)


class TestJointWeightUncertainty:
    def test_selects_observed_feasible_portfolios_not_marginal_quantile_vector(self):
        tickers = ["A", "B", "C"]
        allocations = np.array(
            [
                [0.60, 0.40, 0.00],
                [0.45, 0.40, 0.15],
                [0.30, 0.40, 0.30],
                [0.15, 0.40, 0.45],
                [0.00, 0.40, 0.60],
            ]
        )
        groups = [
            AssetGroup(name="Exact", tickers=["A", "C"], budget=0.60),
            AssetGroup(name="Auto", tickers=["B"], budget=0.0),
        ]

        metadata, scenarios = _joint_weight_uncertainty(
            allocations,
            tickers,
            [(0.0, 1.0)] * 3,
            groups,
            (1.0, 1.0),
        )

        marginal_p10 = np.percentile(allocations, 10, axis=0)
        assert marginal_p10[[0, 2]].sum() != pytest.approx(0.60, abs=1e-6)
        for name, portfolio in scenarios.items():
            assert any(np.array_equal(portfolio, observed) for observed in allocations)
            assert portfolio.sum() == pytest.approx(1.0, abs=1e-12)
            assert portfolio[[0, 2]].sum() == pytest.approx(0.60, abs=1e-12)
            serialized = np.array([metadata["scenarios"][name]["weights"][ticker] for ticker in tickers])
            np.testing.assert_array_equal(serialized, portfolio)


class TestKellyCriterion:
    @pytest.fixture
    def assets_with_returns(self):
        mean_ret = np.array([0.10, 0.05, 0.08])
        cov = np.array(
            [
                [0.04, 0.01, 0.015],
                [0.01, 0.02, 0.005],
                [0.015, 0.005, 0.03],
            ]
        )
        bounds = [(0.0, 1.0)] * 3
        rng = np.random.default_rng(42)
        returns_matrix = rng.multivariate_normal(mean_ret / 12, cov / 12, size=240)
        return mean_ret, cov, bounds, returns_matrix

    def test_kelly_weights_sum_to_one(self, assets_with_returns):
        mean_ret, cov, bounds, returns_matrix = assets_with_returns
        w = _optimize_single(mean_ret, cov, 0.04, bounds, "kelly", returns_matrix=returns_matrix)
        assert w is not None
        assert abs(np.sum(w) - 1.0) < 1e-6

    def test_kelly_with_leverage_exceeds_one(self, assets_with_returns):
        mean_ret, cov, bounds, returns_matrix = assets_with_returns
        lev_bounds = [(0.0, 2.0)] * 3
        w = _optimize_single(
            mean_ret,
            cov,
            0.04,
            lev_bounds,
            "kelly",
            returns_matrix=returns_matrix,
            leverage_range=(1.0, 2.0),
            borrow_rate=0.035,
        )
        assert w is not None
        assert np.sum(w) > 1.01

    def test_single_asset_kelly_solves_bounded_leverage_objective(self):
        returns_matrix = np.resize(np.array([0.015, 0.025]), (120, 1))
        weights = _optimize_single(
            np.array([0.24]),
            np.array([[0.0012]]),
            0.0,
            [(0.0, 1.60)],
            "kelly",
            returns_matrix=returns_matrix,
            leverage_range=(1.0, 2.0),
            borrow_rate=0.03,
        )

        assert weights is not None
        assert weights[0] == pytest.approx(1.60, abs=1e-10)

    def test_single_asset_kelly_respects_absolute_group_budget(self):
        returns_matrix = np.full((120, 1), 0.02)
        weights = _optimize_single(
            np.array([0.24]),
            np.array([[0.001]]),
            0.0,
            [(0.0, 1.50)],
            "kelly",
            returns_matrix=returns_matrix,
            groups=[AssetGroup(name="Exact", tickers=["A"], budget=1.25, max_weight=1.50)],
            ticker_list=["A"],
            leverage_range=(1.0, 1.50),
            borrow_rate=0.03,
        )

        assert weights is not None
        assert weights[0] == pytest.approx(1.25, abs=1e-12)

    @pytest.mark.parametrize(
        ("risk_free_rate", "borrow_rate", "expected_weight"),
        [(0.05, 0.03, 1.50), (0.01, 0.03, 1.20)],
        ids=["rf-above-borrow-upper-endpoint", "rf-below-borrow-lower-endpoint"],
    )
    def test_single_asset_sharpe_uses_net_financing_spread_oracle(
        self,
        risk_free_rate,
        borrow_rate,
        expected_weight,
    ):
        mean_ret = np.array([0.12])
        cov = np.array([[0.04]])
        weights = _optimize_single(
            mean_ret,
            cov,
            risk_free_rate,
            [(1.20, 1.50)],
            "sharpe",
            leverage_range=(1.20, 1.50),
            borrow_rate=borrow_rate,
        )

        def hand_sharpe(weight):
            net_return = weight * mean_ret[0] - (weight - 1.0) * borrow_rate
            return (net_return - risk_free_rate) / (weight * np.sqrt(cov[0, 0]))

        assert weights is not None
        assert weights[0] == pytest.approx(expected_weight, abs=1e-12)
        other_endpoint = 1.20 if expected_weight == 1.50 else 1.50
        assert hand_sharpe(expected_weight) > hand_sharpe(other_endpoint)

    def test_single_asset_sharpe_preserves_exact_group_target(self):
        weights = _optimize_single(
            np.array([0.12]),
            np.array([[0.04]]),
            0.05,
            [(1.0, 1.5)],
            "sharpe",
            groups=[AssetGroup(name="Exact", tickers=["A"], budget=1.25)],
            ticker_list=["A"],
            leverage_range=(1.0, 1.5),
            borrow_rate=0.03,
        )

        assert weights is not None
        assert weights[0] == pytest.approx(1.25, abs=1e-12)

    def test_single_asset_sharpe_zero_variance_fails_loudly(self):
        weights = _optimize_single(
            np.array([0.12]),
            np.array([[0.0]]),
            0.05,
            [(1.20, 1.50)],
            "sharpe",
            leverage_range=(1.20, 1.50),
            borrow_rate=0.03,
        )

        assert weights is None

    def test_single_asset_sortino_matches_multi_breakpoint_numerical_oracle(self):
        monthly_returns = np.array([-0.02, 0.002, 0.005, 0.008, 0.04, 0.08])
        borrow_rate = 0.12
        weights = _optimize_single(
            np.array([monthly_returns.mean() * 12.0]),
            np.array([[monthly_returns.var(ddof=1) * 12.0]]),
            0.0,
            [(1.0, 6.0)],
            "sortino",
            returns_matrix=monthly_returns[:, None],
            leverage_range=(1.0, 6.0),
            borrow_rate=borrow_rate,
        )

        oracle_weights = np.linspace(1.0, 6.0, 100_001)
        net_returns = (
            oracle_weights[:, None] * monthly_returns[None, :] - (oracle_weights[:, None] - 1.0) * borrow_rate / 12.0
        )
        downside = np.sqrt(np.mean(np.minimum(net_returns, 0.0) ** 2, axis=1))
        oracle_scores = np.mean(net_returns, axis=1) / downside
        oracle_weight = float(oracle_weights[int(np.argmax(oracle_scores))])

        assert weights is not None
        assert weights[0] == pytest.approx(oracle_weight, abs=5e-5)
        assert weights[0] == pytest.approx(1.0, abs=1e-12)

    def test_single_asset_sortino_undefined_downside_fails_loudly(self):
        monthly_returns = np.array([0.002, 0.004, 0.006])
        weights = _optimize_single(
            np.array([monthly_returns.mean() * 12.0]),
            np.array([[monthly_returns.var(ddof=1) * 12.0]]),
            0.0,
            [(1.0, 3.0)],
            "sortino",
            returns_matrix=monthly_returns[:, None],
            leverage_range=(1.0, 3.0),
            borrow_rate=0.12,
        )

        assert weights is None

    def test_kelly_high_borrow_less_leverage(self, assets_with_returns):
        mean_ret, cov, bounds, returns_matrix = assets_with_returns
        lev_bounds = [(0.0, 2.0)] * 3
        w_high = _optimize_single(
            mean_ret,
            cov,
            0.04,
            lev_bounds,
            "kelly",
            returns_matrix=returns_matrix,
            leverage_range=(1.0, 2.0),
            borrow_rate=0.12,
        )
        w_low = _optimize_single(
            mean_ret,
            cov,
            0.04,
            lev_bounds,
            "kelly",
            returns_matrix=returns_matrix,
            leverage_range=(1.0, 2.0),
            borrow_rate=0.035,
        )
        assert w_high is not None
        assert w_low is not None
        assert np.sum(w_high) < np.sum(w_low)

    def test_kelly_differs_from_sharpe(self, assets_with_returns):
        mean_ret, cov, bounds, returns_matrix = assets_with_returns
        w_kelly = _optimize_single(mean_ret, cov, 0.04, bounds, "kelly", returns_matrix=returns_matrix)
        w_sharpe = _optimize_single(mean_ret, cov, 0.04, bounds, "sharpe", returns_matrix=returns_matrix)
        assert w_kelly is not None
        assert w_sharpe is not None
        assert not np.allclose(w_kelly, w_sharpe, atol=1e-3)

    def test_kelly_bankruptcy_month_gets_steep_penalty(self):
        returns_matrix = np.column_stack(
            [
                np.array([2.00] * 119 + [-1.50], dtype=float),
                np.full(120, 0.005, dtype=float),
            ]
        )
        mean_ret = np.mean(returns_matrix, axis=0) * 12
        cov = np.cov(returns_matrix, rowvar=False) * 12
        w = _optimize_single(
            mean_ret,
            cov,
            0.0,
            [(0.0, 1.0), (0.0, 1.0)],
            "kelly",
            returns_matrix=returns_matrix,
        )
        assert w is not None
        worst_month_growth = 1.0 + float(returns_matrix[-1] @ w)
        assert worst_month_growth > 0.0

    @pytest.mark.parametrize(
        "monthly_return",
        [
            -0.80,
            -(1.0 - (0.12 / 12.0) * 0.50) / 1.50,
        ],
        ids=["negative-multiplier", "zero-multiplier"],
    )
    def test_multiasset_kelly_rejects_exact_leveraged_book_outside_log_domain(self, monthly_return):
        returns_matrix = np.tile(np.array([[monthly_return, monthly_return]]), (12, 1))
        weights = _optimize_single(
            np.mean(returns_matrix, axis=0) * 12.0,
            np.cov(returns_matrix, rowvar=False) * 12.0,
            0.0,
            [(0.0, 1.50), (0.0, 1.50)],
            "kelly",
            returns_matrix=returns_matrix,
            groups=[
                AssetGroup(name="Exact A", tickers=["A"], budget=0.75),
                AssetGroup(name="Exact B", tickers=["B"], budget=0.75),
            ],
            ticker_list=["A", "B"],
            leverage_range=(1.0, 1.50),
            borrow_rate=0.12,
        )

        assert weights is None

    def test_multiasset_kelly_finds_safe_financed_alternative_from_unsafe_seed(self):
        returns_matrix = np.tile(np.array([[0.02, 0.20]]), (119, 1))
        returns_matrix = np.vstack([returns_matrix, np.array([-1.40, -0.30])])
        weights = _optimize_single(
            np.mean(returns_matrix, axis=0) * 12.0,
            np.cov(returns_matrix, rowvar=False) * 12.0,
            0.0,
            [(0.0, 1.50), (0.0, 1.50)],
            "kelly",
            returns_matrix=returns_matrix,
            groups=[
                AssetGroup(name="Exact A", tickers=["A"], budget=0.60),
                AssetGroup(name="Auto B", tickers=["B"], budget=0.0),
            ],
            ticker_list=["A", "B"],
            leverage_range=(1.0, 1.50),
            borrow_rate=0.12,
        )

        assert weights is not None
        assert weights[0] == pytest.approx(0.60, abs=2e-7)
        assert 1.0 <= np.sum(weights) <= 1.50
        borrow_monthly = max(float(np.sum(weights)) - 1.0, 0.0) * 0.12 / 12.0
        financed_growth = 1.0 + returns_matrix @ weights - borrow_monthly
        assert np.all(financed_growth > 0.0)


class TestBayesSteinShrinkage:
    def test_identical_returns_fail_rank_validation(self):
        rng = np.random.default_rng(42)
        returns = rng.normal(0.005, 0.03, size=(120, 1))
        returns = np.hstack([returns, returns, returns])
        with pytest.raises(ValueError, match="rank-deficient"):
            _shrink_returns(returns)

    def test_singular_covariance_fails_loudly(self):
        rng = np.random.default_rng(42)
        base = rng.normal(0.005, 0.03, size=(120, 2))
        dependent = base[:, 0] + base[:, 1]
        returns = np.column_stack([base, dependent.reshape(-1, 1)])
        with pytest.raises(ValueError, match="rank-deficient"):
            _shrink_returns(returns)

    def test_covariance_condition_number_fails_loudly(self):
        nearly_singular = np.array(
            [
                [1.0, 1.0 - 1e-12],
                [1.0 - 1e-12, 1.0],
            ]
        )

        with pytest.raises(ValueError, match="ill-conditioned"):
            _validate_covariance(nearly_singular, context="Synthetic covariance")

    def test_lambda_uses_jorion_finite_sample_covariance_scaling(self):
        rng = np.random.default_rng(2026)
        returns = rng.normal([0.012, 0.004, 0.009], [0.02, 0.03, 0.025], size=(180, 3))
        shrunk = _shrink_returns(returns)

        t_obs, n_assets = returns.shape
        mu_m = np.mean(returns, axis=0)
        sigma_m = np.cov(returns, rowvar=False)
        ones = np.ones(n_assets)
        target_m = float(ones @ np.linalg.solve(sigma_m, mu_m) / (ones @ np.linalg.solve(sigma_m, ones)))
        delta_m = mu_m - target_m
        sigma_jorion = sigma_m * (t_obs - 1) / (t_obs - n_assets - 2)
        lam_m = (n_assets + 2) / ((n_assets + 2) + t_obs * float(delta_m @ np.linalg.inv(sigma_jorion) @ delta_m))
        expected = ((1 - lam_m) * mu_m + lam_m * target_m) * 12

        mu_a = mu_m * 12
        sigma_a = sigma_m * 12
        target_a = target_m * 12
        delta_a = mu_a - target_a
        lam_a = (n_assets + 2) / ((n_assets + 2) + t_obs * float(delta_a @ np.linalg.inv(sigma_a) @ delta_a))
        annualized_wrong = (1 - lam_a) * mu_a + lam_a * target_a

        np.testing.assert_allclose(shrunk, expected, rtol=1e-12, atol=1e-12)
        assert np.linalg.norm(shrunk - expected) < np.linalg.norm(annualized_wrong - expected)

    def test_jorion_scaling_fails_when_sample_size_is_undefined(self):
        returns = np.array(
            [
                [0.01, 0.02, 0.03],
                [0.02, 0.01, 0.04],
                [0.03, 0.04, 0.01],
                [0.04, 0.03, 0.02],
                [0.05, 0.06, 0.04],
            ]
        )

        with pytest.raises(ValueError, match="requires T > N \\+ 2"):
            _shrink_returns(returns)


class TestHRP:
    def test_single_asset(self):
        cov = np.array([[0.04]])
        w, order = _hrp_weights(cov)
        assert abs(w[0] - 1.0) < 1e-10

    def test_two_asset_inverse_variance(self):
        cov = np.array([[0.04, 0.0], [0.0, 0.01]])
        w, order = _hrp_weights(cov)
        assert w[1] > w[0]

    def test_zero_variance_asset_fails_loudly(self):
        cov = np.array(
            [
                [0.04, 0.01, 0.0],
                [0.01, 0.03, 0.0],
                [0.0, 0.0, 0.0],
            ]
        )

        with pytest.raises(ValueError, match="zero-variance"):
            _hrp_weights(cov)

    def test_kappa_zero_pure_risk_parity(self):
        rng = np.random.default_rng(42)
        returns = rng.normal([0.01, 0.005, 0.003], 0.03, size=(120, 3))
        cov = np.cov(returns, rowvar=False) * 12
        exp_ret = np.array([0.12, 0.06, 0.04])

        w_no_ret, _ = _hrp_weights(cov, expected_returns=None, kappa=0)
        w_with_ret, _ = _hrp_weights(cov, expected_returns=exp_ret, kappa=0)
        np.testing.assert_allclose(w_no_ret, w_with_ret, atol=1e-10)

    def test_kappa_positive_tilts_toward_high_return(self):
        np.random.default_rng(42)
        cov = np.eye(3) * 0.04
        exp_ret = np.array([0.20, 0.05, 0.05])

        w_pure, _ = _hrp_weights(cov, kappa=0)
        w_tilted, _ = _hrp_weights(cov, expected_returns=exp_ret, kappa=2.0)
        assert w_tilted[0] > w_pure[0]

    def test_matches_lopez_de_prado_2016_single_linkage_tree(self):
        rng = np.random.default_rng(1)
        loadings = rng.normal(size=(6, 6))
        cov = loadings @ loadings.T

        weights, order = _hrp_weights(cov)

        np.testing.assert_array_equal(order, [5, 0, 1, 3, 2, 4])
        np.testing.assert_allclose(
            weights,
            [0.13887570, 0.43910764, 0.23210486, 0.11217473, 0.02579675, 0.05194033],
            rtol=0.0,
            atol=5e-9,
        )


class TestHRPGrouped:
    @pytest.fixture
    def grouped_setup(self):
        rng = np.random.default_rng(42)
        returns = rng.normal(0.005, 0.03, size=(120, 4))
        cov = np.cov(returns, rowvar=False) * 12
        tickers = ["SPY", "EFA", "GLD", "TLT"]
        return cov, tickers

    def test_explicit_budget_respected(self, grouped_setup):
        cov, tickers = grouped_setup
        groups = [
            AssetGroup(name="Equity", tickers=["SPY", "EFA"], budget=0.7),
            AssetGroup(name="Safe", tickers=["GLD", "TLT"], budget=0.3),
        ]
        w = _hrp_weights_grouped(cov, tickers, groups)
        equity_w = w[0] + w[1]
        safe_w = w[2] + w[3]
        assert abs(equity_w - 0.7) < 0.01
        assert abs(safe_w - 0.3) < 0.01

    def test_ungrouped_tickers_assigned(self, grouped_setup):
        cov, tickers = grouped_setup
        groups = [
            AssetGroup(name="Equity", tickers=["SPY", "EFA"], budget=0),
        ]
        w = _hrp_weights_grouped(cov, tickers, groups)
        assert abs(np.sum(w) - 1.0) < 1e-6
        assert np.all(w > 0)

    def test_auto_budget_via_top_level_hrp(self, grouped_setup):
        cov, tickers = grouped_setup
        groups = [
            AssetGroup(name="Equity", tickers=["SPY", "EFA"], budget=0),
            AssetGroup(name="Safe", tickers=["GLD", "TLT"], budget=0),
        ]
        w = _hrp_weights_grouped(cov, tickers, groups)
        assert abs(np.sum(w) - 1.0) < 1e-6
        assert w[0] + w[1] > 0
        assert w[2] + w[3] > 0

    def test_zero_budget_group_receives_exact_remainder(self, grouped_setup):
        cov, tickers = grouped_setup
        groups = [
            AssetGroup(name="Exact", tickers=["SPY", "EFA"], budget=0.30),
            AssetGroup(name="Auto", tickers=["GLD", "TLT"], budget=0.0),
        ]
        w = _hrp_weights_grouped(cov, tickers, groups)
        assert np.sum(w[:2]) == pytest.approx(0.30, abs=1e-10)
        assert np.sum(w[2:]) == pytest.approx(0.70, abs=1e-10)

    def test_leveraged_target_gross_keeps_exact_budget_and_assigns_auto_remainder(self):
        cov = np.diag([0.04, 0.02])
        groups = [
            AssetGroup(name="Exact", tickers=["A"], budget=0.50),
            AssetGroup(name="Auto", tickers=["B"], budget=0.0),
        ]

        weights = _hrp_weights_grouped(cov, ["A", "B"], groups, target_gross=1.50)

        np.testing.assert_allclose(weights, [0.50, 1.00], atol=1e-12, rtol=0.0)

    def test_incomplete_exhaustive_exact_budgets_fail_loudly(self, grouped_setup):
        cov, tickers = grouped_setup
        groups = [
            AssetGroup(name="First", tickers=["SPY", "EFA"], budget=0.30),
            AssetGroup(name="Second", tickers=["GLD", "TLT"], budget=0.30),
        ]
        with pytest.raises(ValueError, match="unassigned remainder"):
            _hrp_weights_grouped(cov, tickers, groups)


class TestEfficientFrontier:
    @pytest.fixture
    def frontier_inputs(self):
        mean_ret = np.array([0.10, 0.05, 0.08])
        cov = np.array(
            [
                [0.04, 0.01, 0.015],
                [0.01, 0.02, 0.005],
                [0.015, 0.005, 0.03],
            ]
        )
        bounds = [(0.0, 1.0)] * 3
        return mean_ret, cov, bounds

    def test_nonempty_sorted_by_risk_and_within_bounds(self, frontier_inputs):
        mean_ret, cov, bounds = frontier_inputs
        frontier = _compute_frontier(mean_ret, cov, bounds, n_points=20)
        assert len(frontier) > 0
        risks = [p["risk"] for p in frontier]
        assert risks == sorted(risks)
        for pt in frontier:
            for _idx_str, w_val in pt["weights"].items():
                assert -1e-4 <= w_val <= 1.0 + 1e-4

    def test_group_budget_is_exact_on_frontier_points(self):
        mean_ret = np.array([0.30, 0.02])
        cov = np.array([[0.04, 0.0], [0.0, 0.04]])
        bounds = [(0.0, 1.0), (0.0, 1.0)]
        groups = [AssetGroup(name="High", tickers=["HIGH"], budget=0.30)]

        frontier = _compute_frontier(
            mean_ret,
            cov,
            bounds,
            n_points=10,
            groups=groups,
            ticker_list=["HIGH", "LOW"],
        )

        assert frontier
        for point in frontier:
            assert point["weights"]["0"] == pytest.approx(0.30, abs=1e-4)

    def test_group_budget_is_exact_at_cml_tangency(self):
        mean_ret = np.array([0.30, 0.02])
        cov = np.array([[0.04, 0.0], [0.0, 0.04]])
        bounds = [(0.0, 1.0), (0.0, 1.0)]
        groups = [AssetGroup(name="High", tickers=["HIGH"], budget=0.30)]

        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.0,
            max_leverage=1.0,
            borrow_rate=0.0,
            groups=groups,
            ticker_list=["HIGH", "LOW"],
        )

        assert cml is not None
        max_feasible_return = 0.30 * 0.30 + 0.70 * 0.02
        assert cml["tangency"]["return"] <= max_feasible_return + 1e-6

    def test_cml_partial_exact_group_budget_preserves_automatic_remainder_frontier(self):
        mean_ret = np.array([0.30, 0.02])
        cov = np.diag([0.04, 0.04])
        bounds = [(0.0, 1.5), (0.0, 1.5)]
        groups = [AssetGroup(name="Exact", tickers=["A"], budget=0.30)]
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.01,
            max_leverage=1.5,
            borrow_rate=0.03,
            groups=groups,
            ticker_list=["A", "B"],
        )

        assert cml is not None
        vectors = _assert_cml_points_feasible(
            cml,
            mean_ret,
            cov,
            bounds,
            0.01,
            1.5,
            0.03,
            groups,
            ["A", "B"],
        )
        assert len(vectors) > 1
        assert all(vector[0] == pytest.approx(0.30, abs=2e-6) for vector in vectors)
        assert cml["cml_points"][0]["leverage"] == pytest.approx(0.30, abs=2e-6)
        assert cml["cml_points"][-1]["leverage"] == pytest.approx(1.0, abs=2e-6)

    @pytest.mark.parametrize("minimum_kind", ["asset", "group"])
    def test_cml_starts_at_binding_absolute_minimum(self, minimum_kind):
        mean_ret = np.array([0.20, 0.04])
        cov = np.diag([0.01, 0.05])
        bounds = [(0.40, 1.5), (0.0, 1.5)] if minimum_kind == "asset" else [(0.0, 1.5)] * 2
        groups = [AssetGroup(name="Minimum", tickers=["A"], min_weight=0.40)] if minimum_kind == "group" else None
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.01,
            max_leverage=1.5,
            borrow_rate=0.03,
            groups=groups,
            ticker_list=["A", "B"] if groups else None,
        )

        assert cml is not None
        vectors = _assert_cml_points_feasible(
            cml,
            mean_ret,
            cov,
            bounds,
            0.01,
            1.5,
            0.03,
            groups,
            ["A", "B"] if groups else None,
        )
        assert vectors[0][0] == pytest.approx(0.40, abs=2e-6)
        assert cml["cml_points"][0]["leverage"] > 0.0

    def test_cml_multiple_exact_budgets_emit_only_jointly_feasible_multiplier(self):
        mean_ret = np.array([0.20, 0.04])
        cov = np.diag([0.01, 0.05])
        bounds = [(0.0, 1.5)] * 2
        groups = [
            AssetGroup(name="A target", tickers=["A"], budget=0.30),
            AssetGroup(name="B target", tickers=["B"], budget=0.70),
        ]
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.01,
            max_leverage=1.5,
            borrow_rate=0.03,
            groups=groups,
            ticker_list=["A", "B"],
        )

        assert cml is not None
        vectors = _assert_cml_points_feasible(
            cml,
            mean_ret,
            cov,
            bounds,
            0.01,
            1.5,
            0.03,
            groups,
            ["A", "B"],
        )
        assert len(vectors) == 1
        np.testing.assert_allclose(vectors[0], [0.30, 0.70], atol=2e-6, rtol=0.0)

    @pytest.mark.parametrize(
        ("mean_ret", "cov", "bounds", "groups", "ticker_list", "expected_interval"),
        [
            (
                np.array([0.12]),
                np.array([[0.04]]),
                [(1.20, 1.50)],
                None,
                None,
                (1.20, 1.50),
            ),
            (
                np.array([0.12, 0.08]),
                np.diag([0.04, 0.03]),
                [(0.0, 1.50)] * 2,
                [AssetGroup(name="Risk floor", tickers=["A", "B"], min_weight=1.20)],
                ["A", "B"],
                (1.20, 1.50),
            ),
            (
                np.array([0.12, 0.08]),
                np.diag([0.04, 0.03]),
                [(0.0, 1.50)] * 2,
                [AssetGroup(name="Whole book", tickers=["A", "B"], budget=1.25)],
                ["A", "B"],
                (1.25, 1.25),
            ),
            (
                np.array([0.12, 0.08]),
                np.diag([0.04, 0.03]),
                [(0.0, 1.50)] * 2,
                [
                    AssetGroup(name="Exact A", tickers=["A"], budget=0.75),
                    AssetGroup(name="Exact B", tickers=["B"], budget=0.75),
                ],
                ["A", "B"],
                (1.50, 1.50),
            ),
        ],
    )
    def test_cml_uses_final_space_tangency_when_constraints_require_leverage(
        self,
        mean_ret,
        cov,
        bounds,
        groups,
        ticker_list,
        expected_interval,
    ):
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.02,
            max_leverage=1.50,
            borrow_rate=0.01,
            groups=groups,
            ticker_list=ticker_list,
        )

        assert cml is not None
        _assert_cml_points_feasible(
            cml,
            mean_ret,
            cov,
            bounds,
            0.02,
            1.50,
            0.01,
            groups,
            ticker_list,
        )
        assert cml["cml_points"][0]["leverage"] == pytest.approx(expected_interval[0], abs=2e-6)
        assert cml["cml_points"][-1]["leverage"] == pytest.approx(expected_interval[1], abs=2e-6)
        assert expected_interval[0] - 2e-6 <= cml["tangency"]["leverage"] <= expected_interval[1] + 2e-6

    def test_cml_handles_collapsed_multiasset_exhaustive_budget_domain(self):
        mean_ret, cov, bounds, groups, ticker_list, budgets, max_leverage = _multiasset_exhaustive_budget_case()
        target_gross = sum(budgets)

        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.02,
            max_leverage=max_leverage,
            borrow_rate=0.01,
            groups=groups,
            ticker_list=ticker_list,
        )

        assert len(cml["cml_points"]) == 1
        vectors = _assert_cml_points_feasible(
            cml,
            mean_ret,
            cov,
            bounds,
            0.02,
            max_leverage,
            0.01,
            groups,
            ticker_list,
        )
        assert cml["tangency"]["leverage"] == pytest.approx(target_gross, abs=2e-7)
        assert vectors[0][:3].sum() == pytest.approx(budgets[0], abs=2e-7)
        assert vectors[0][3:].sum() == pytest.approx(budgets[1], abs=2e-7)

    def test_cml_fixed_gross_transform_matches_boundary_sharpe_oracle(self):
        rng = np.random.default_rng(2026072902)
        for _case in range(17):
            n_assets = int(rng.integers(2, 7))
            covariance_seed = rng.normal(size=(n_assets, n_assets))
            cov = covariance_seed @ covariance_seed.T * 0.01 + np.eye(n_assets) * 1e-4
            mean_ret = rng.uniform(0.03, 0.25, size=n_assets)
            max_leverage = float(rng.uniform(1.2, 2.0))
            target_gross = float(rng.uniform(1.01, max_leverage))
            split = int(rng.integers(1, n_assets))
            budgets = rng.dirichlet(np.ones(2)) * target_gross

        ticker_list = [f"T{i}" for i in range(n_assets)]
        groups = [
            AssetGroup(name="First", tickers=ticker_list[:split], budget=float(budgets[0])),
            AssetGroup(name="Second", tickers=ticker_list[split:], budget=float(budgets[1])),
        ]
        bounds = [(0.0, max_leverage)] * n_assets

        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.04,
            max_leverage=max_leverage,
            borrow_rate=0.035,
            groups=groups,
            ticker_list=ticker_list,
        )

        weights = np.array([cml["tangency"]["weights"][str(i)] for i in range(n_assets)])
        net_excess = float(weights @ mean_ret - 0.04 - (target_gross - 1.0) * 0.035)
        sharpe = net_excess / float(np.sqrt(weights @ cov @ weights))
        assert len(cml["cml_points"]) == 1
        assert _weights_are_feasible(
            weights,
            bounds,
            groups,
            ticker_list,
            gross_range=(target_gross, target_gross),
            tolerance=2e-7,
        )
        assert sharpe == pytest.approx(7.820412094, abs=2e-8)

    def test_cml_rejects_fixed_gross_domain_without_positive_excess_return(self):
        with pytest.raises(ValueError, match="CML tangency is undefined"):
            _compute_cml(
                np.array([0.02, 0.02]),
                np.diag([0.02, 0.03]),
                [(0.0, 1.5)] * 2,
                rf=0.04,
                max_leverage=1.5,
                borrow_rate=0.035,
                groups=[
                    AssetGroup(name="First", tickers=["A"], budget=0.60),
                    AssetGroup(name="Second", tickers=["B"], budget=0.50),
                ],
                ticker_list=["A", "B"],
            )

    @pytest.mark.parametrize("path", ["gross_one", "single_asset", "fixed_gross", "variable_gross"])
    def test_cml_never_serializes_cash_dominated_risky_tangency(self, path):
        mean_ret = np.array([0.02, 0.03])
        cov = np.diag([0.09, 0.01])
        bounds = [(0.0, 1.5)] * 2
        groups = None
        ticker_list = None
        if path == "single_asset":
            mean_ret = np.array([0.02])
            cov = np.array([[0.09]])
            bounds = [(0.0, 1.5)]
        elif path == "fixed_gross":
            groups = [AssetGroup(name="Whole book", tickers=["A", "B"], budget=1.20)]
            ticker_list = ["A", "B"]
        elif path == "variable_gross":
            groups = [AssetGroup(name="Risk floor", tickers=["A", "B"], min_weight=1.20)]
            ticker_list = ["A", "B"]

        with pytest.raises(ValueError, match="CML tangency is undefined"):
            _compute_cml(
                mean_ret,
                cov,
                bounds,
                rf=0.04,
                max_leverage=1.5,
                borrow_rate=0.10,
                groups=groups,
                ticker_list=ticker_list,
            )

    @pytest.mark.parametrize(
        ("mean_ret", "cov", "rf", "borrow_rate"),
        [
            (np.array([0.10, 0.06]), np.diag([0.09, 0.01]), 0.04, 0.10),
            (
                np.array([0.14, 0.06]),
                np.array([[0.22**2, 0.1 * 0.22 * 0.08], [0.1 * 0.22 * 0.08, 0.08**2]]),
                0.04,
                0.08,
            ),
        ],
        ids=["borrow-rate-equals-best-return", "distinct-lend-borrow-tangencies"],
    )
    def test_financing_aware_capital_allocation_envelope_is_not_dominated(
        self,
        mean_ret,
        cov,
        rf,
        borrow_rate,
    ):
        cml = _compute_cml(
            mean_ret,
            cov,
            [(0.0, 1.5)] * 2,
            rf=rf,
            max_leverage=1.5,
            borrow_rate=borrow_rate,
        )

        _assert_cml_points_feasible(cml, mean_ret, cov, [(0.0, 1.5)] * 2, rf, 1.5, borrow_rate)
        _assert_two_asset_envelope_not_grid_dominated(cml, mean_ret, cov, rf, borrow_rate, 1.5)
        assert any(point["leverage"] == pytest.approx(1.0, abs=1e-12) for point in cml["cml_points"])
        if borrow_rate == pytest.approx(float(np.max(mean_ret))):
            assert max(point["leverage"] for point in cml["cml_points"]) == pytest.approx(1.0, abs=2e-6)
        else:
            assert cml["cml_points"][-1]["leverage"] == pytest.approx(1.5, abs=2e-6)
            assert cml["cml_points"][-1]["weights"]["0"] == pytest.approx(1.5, abs=2e-6)
            borrow_tangency = _optimize_fixed_gross_sharpe(
                mean_ret,
                cov,
                borrow_rate,
                [(0.0, 1.5)] * 2,
                None,
                None,
                1.0,
                borrow_rate,
                np.array([0.5, 0.5]),
                None,
            )
            assert borrow_tangency is not None
            assert any(
                np.linalg.norm(np.array([point["weights"]["0"], point["weights"]["1"]]) - borrow_tangency) <= 2e-7
                for point in cml["cml_points"]
            )

    def test_financing_envelope_does_not_scale_a_tangency_through_an_absolute_cap(self):
        mean_ret = np.array([0.20, 0.06])
        cov = np.diag([0.04, 0.01])
        bounds = [(0.0, 0.30), (0.0, 1.50)]

        cml = _compute_cml(mean_ret, cov, bounds, rf=0.04, max_leverage=1.5, borrow_rate=0.08)

        _assert_cml_points_feasible(cml, mean_ret, cov, bounds, 0.04, 1.5, 0.08)
        _assert_two_asset_envelope_not_grid_dominated(
            cml,
            mean_ret,
            cov,
            0.04,
            0.08,
            1.5,
            bounds=bounds,
        )
        dominated_ray_weight = np.array([0.15505617977528088, 0.3617977528089887])
        assert all(
            np.linalg.norm(np.array(list(point["weights"].values())) - dominated_ray_weight) > 1e-4
            for point in cml["cml_points"]
        )

    def test_financing_envelope_keeps_partial_budget_leveraged_endpoint(self):
        mean_ret = np.array([0.06, 0.20])
        cov = np.diag([0.01, 0.04])
        bounds = [(0.0, 1.5)] * 2
        groups = [AssetGroup(name="A exact", tickers=["A"], budget=0.30)]

        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.04,
            max_leverage=1.5,
            borrow_rate=0.08,
            groups=groups,
            ticker_list=["A", "B"],
        )

        _assert_cml_points_feasible(cml, mean_ret, cov, bounds, 0.04, 1.5, 0.08, groups, ["A", "B"])
        endpoint = np.array(list(cml["cml_points"][-1]["weights"].values()))
        np.testing.assert_allclose(endpoint, [0.30, 1.20], atol=2e-6, rtol=0.0)
        assert cml["cml_points"][-1]["return"] == pytest.approx(0.218, abs=5e-7)

    @pytest.mark.parametrize(
        ("mean_ret", "cov", "bounds", "groups", "ticker_list"),
        [
            (
                np.array([0.20, 0.06]),
                np.diag([0.04, 0.01]),
                [(0.0, 0.30), (0.0, 1.50)],
                None,
                None,
            ),
            (
                np.array([0.17, 0.08]),
                np.array([[0.032, 0.002], [0.002, 0.012]]),
                [(0.05, 0.55), (0.10, 1.20)],
                [
                    AssetGroup(name="A cap", tickers=["A"], max_weight=0.35),
                    AssetGroup(name="B floor", tickers=["B"], min_weight=0.15),
                ],
                ["A", "B"],
            ),
            (
                np.array([0.06, 0.20]),
                np.diag([0.01, 0.04]),
                [(0.0, 1.50), (0.0, 1.20)],
                [AssetGroup(name="A exact", tickers=["A"], budget=0.30)],
                ["A", "B"],
            ),
        ],
        ids=["asset-cap", "absolute-and-group-bounds", "partial-exact-budget"],
    )
    def test_financing_envelope_heterogeneous_constraints_are_grid_pareto_efficient(
        self,
        mean_ret,
        cov,
        bounds,
        groups,
        ticker_list,
    ):
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.04,
            max_leverage=1.5,
            borrow_rate=0.08,
            groups=groups,
            ticker_list=ticker_list,
        )

        _assert_two_asset_envelope_not_grid_dominated(
            cml,
            mean_ret,
            cov,
            0.04,
            0.08,
            1.5,
            bounds=bounds,
            groups=groups,
            ticker_list=ticker_list,
            grid_size=601,
        )

    def test_small_real_frontier_span_cannot_inject_a_dominated_bridge_point(self):
        mean_ret = np.array([0.04393652261688149, 0.04057316875238177])
        cov = np.array(
            [
                [0.00840445799170367, 0.00705664937818578],
                [0.00705664937818578, 0.04287129635050309],
            ]
        )
        rf = 0.029851369564811162
        borrow_rate = 0.06359004513853883
        bounds = [(0.0, 1.5)] * 2

        frontier = _compute_frontier(mean_ret, cov, bounds, n_points=30)
        cml = _compute_cml(mean_ret, cov, bounds, rf, 1.5, borrow_rate, n_points=30)

        assert len(frontier) > 1
        assert frontier[-1]["weights"]["0"] == pytest.approx(1.0, abs=2e-6)
        gross_one = [point for point in cml["cml_points"] if point["leverage"] == pytest.approx(1.0, abs=2e-7)]
        assert gross_one
        assert all(point["weights"]["0"] == pytest.approx(1.0, abs=2e-6) for point in gross_one)

    def test_equal_financing_rates_use_one_affine_final_weight_frontier(self):
        mean_ret = np.array([0.14, 0.06])
        cov = np.array([[0.22**2, 0.1 * 0.22 * 0.08], [0.1 * 0.22 * 0.08, 0.08**2]])
        bounds = [(0.0, 1.5)] * 2
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.04,
            max_leverage=1.5,
            borrow_rate=0.04,
        )

        tangency = np.array([cml["tangency"]["weights"]["0"], cml["tangency"]["weights"]["1"]])
        assert len(cml["cml_points"]) == 30
        _assert_two_asset_envelope_not_grid_dominated(cml, mean_ret, cov, 0.04, 0.04, 1.5, bounds=bounds)
        assert any(
            np.linalg.norm(np.array(list(point["weights"].values())) - tangency) <= 2e-7 for point in cml["cml_points"]
        )
        assert any(point["leverage"] == pytest.approx(1.0, abs=1e-12) for point in cml["cml_points"])

    def test_cml_rejects_inconsistent_above_one_constraints(self):
        with pytest.raises(ValueError, match="CML constraints are infeasible"):
            _compute_cml(
                np.array([0.12]),
                np.array([[0.04]]),
                [(1.20, 1.50)],
                rf=0.02,
                max_leverage=1.50,
                borrow_rate=0.01,
                groups=[AssetGroup(name="Conflicting cap", tickers=["A"], max_weight=1.10)],
                ticker_list=["A"],
            )

    def test_cml_rejects_constraints_without_a_leverage_domain(self):
        with pytest.raises(ValueError, match="gross exposure at or above 1"):
            _compute_cml(
                np.array([0.20, 0.04]),
                np.diag([0.01, 0.05]),
                [(0.0, 1.5)] * 2,
                rf=0.01,
                max_leverage=0.90,
                borrow_rate=0.03,
                groups=[AssetGroup(name="Exact", tickers=["A"], budget=0.30)],
                ticker_list=["A", "B"],
            )

    def test_cml_rejects_internally_infeasible_constraints(self):
        with pytest.raises(ValueError, match="CML constraints are infeasible"):
            _compute_cml(
                np.array([0.20, 0.04]),
                np.diag([0.01, 0.05]),
                [(0.0, 0.20), (0.0, 1.5)],
                rf=0.01,
                max_leverage=1.5,
                borrow_rate=0.03,
                groups=[AssetGroup(name="Impossible", tickers=["A"], budget=0.30)],
                ticker_list=["A", "B"],
            )

    def test_cml_rejects_undefined_zero_volatility_tangency(self):
        with pytest.raises(ValueError, match="CML tangency is undefined"):
            _compute_cml(
                np.array([0.20]),
                np.array([[0.0]]),
                [(0.0, 1.5)],
                rf=0.01,
                max_leverage=1.5,
                borrow_rate=0.03,
            )

    def test_unconstrained_cml_preserves_full_ray_with_feasible_implied_weights(self):
        mean_ret = np.array([0.20, 0.04])
        cov = np.diag([0.01, 0.05])
        bounds = [(0.0, 1.5)] * 2
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.01,
            max_leverage=1.5,
            borrow_rate=0.03,
        )

        assert cml is not None
        vectors = _assert_cml_points_feasible(cml, mean_ret, cov, bounds, 0.01, 1.5, 0.03)
        assert len(vectors) == 30
        assert cml["cml_points"][0]["leverage"] == pytest.approx(0.0, abs=1e-12)
        assert any(point["leverage"] == pytest.approx(1.0, abs=1e-12) for point in cml["cml_points"])
        assert cml["cml_points"][-1]["leverage"] == pytest.approx(1.5, abs=1e-12)

    def test_leveraged_frontier_uses_net_return_for_both_endpoints(self):
        mean_ret = np.array([0.10, 0.08])
        cov = np.array([[0.04, 0.0], [0.0, 0.02]])
        frontier = _compute_frontier(
            mean_ret,
            cov,
            [(0.0, 1.5), (0.0, 1.5)],
            n_points=12,
            leverage_range=(1.0, 1.5),
            borrow_rate=0.20,
        )
        assert frontier
        assert max(point["return"] for point in frontier) <= 0.10 + 1e-6
        assert frontier[-1]["return"] == pytest.approx(0.10, abs=1e-6)

    def test_frontier_serializes_full_precision_one_third_budget(self):
        mean_ret = np.array([0.12, 0.08, 0.04])
        cov = np.diag([0.05, 0.03, 0.02])
        groups = [AssetGroup(name="Exact third", tickers=["A"], budget=1.0 / 3.0)]
        frontier = _compute_frontier(
            mean_ret,
            cov,
            [(0.0, 1.0)] * 3,
            n_points=12,
            groups=groups,
            ticker_list=["A", "B", "C"],
        )

        assert frontier
        for point in frontier:
            weights = np.array([point["weights"][str(i)] for i in range(3)])
            assert weights[0] == pytest.approx(1.0 / 3.0, abs=2e-6)
            assert weights.sum() == pytest.approx(1.0, abs=2e-6)
            assert point["return"] == pytest.approx(float(weights @ mean_ret), abs=5e-7)
            assert point["risk"] == pytest.approx(float(np.sqrt(weights @ cov @ weights)), abs=5e-7)

    def test_frontier_three_way_equal_vector_remains_feasible_after_serialization(self):
        mean_ret = np.array([0.12, 0.08, 0.04])
        cov = np.diag([0.05, 0.03, 0.02])
        frontier = _compute_frontier(
            mean_ret,
            cov,
            [(1.0 / 3.0, 1.0 / 3.0)] * 3,
            n_points=8,
        )

        assert frontier
        for point in frontier:
            weights = np.array([point["weights"][str(i)] for i in range(3)])
            np.testing.assert_allclose(weights, np.full(3, 1.0 / 3.0), atol=2e-6, rtol=0.0)
            assert weights.sum() == pytest.approx(1.0, abs=2e-6)

    def test_frontier_exhaustive_exact_budgets_keep_independent_equality_rows(self):
        mean_ret, cov, bounds, groups, tickers, budgets, _max_leverage = _multiasset_exhaustive_budget_case()
        frontier = _compute_frontier(
            mean_ret,
            cov,
            bounds,
            n_points=12,
            leverage_range=(sum(budgets), sum(budgets)),
            borrow_rate=0.01,
            groups=groups,
            ticker_list=tickers,
        )

        assert frontier
        for point in frontier:
            weights = np.array([point["weights"][str(i)] for i in range(len(tickers))])
            assert weights.sum() == pytest.approx(sum(budgets), abs=2e-6)
            assert weights[:3].sum() == pytest.approx(budgets[0], abs=2e-6)
            assert weights[3:].sum() == pytest.approx(budgets[1], abs=2e-6)

    def test_frontier_solves_fixed_weight_with_dependent_group_equality(self):
        _sample, mean_ret, cov, bounds, groups, tickers = _fixed_weight_dependent_group_case()

        frontier = _compute_frontier(mean_ret, cov, bounds, n_points=6, groups=groups, ticker_list=tickers)

        assert frontier
        for point in frontier:
            weights = np.array([point["weights"][str(i)] for i in range(3)])
            assert _weights_are_feasible(weights, bounds, groups, tickers, gross_range=(1.0, 1.0), tolerance=2e-6)
        maximum_return = 0.2 * mean_ret[0] + 0.8 * max(mean_ret[1], mean_ret[2])
        assert frontier[-1]["return"] == pytest.approx(maximum_return, abs=2e-6)

    def test_leveraged_frontier_serialized_vectors_honor_asset_group_and_gross_caps(self):
        mean_ret = np.array([0.18, 0.07])
        cov = np.diag([0.02, 0.04])
        borrow_rate = 0.02
        groups = [AssetGroup(name="Whole book", tickers=["A", "B"], max_weight=4.0 / 3.0)]
        frontier = _compute_frontier(
            mean_ret,
            cov,
            [(0.0, 1.20), (0.0, 1.50)],
            n_points=12,
            leverage_range=(1.0, 1.50),
            borrow_rate=borrow_rate,
            groups=groups,
            ticker_list=["A", "B"],
        )

        assert frontier
        for point in frontier:
            weights = np.array([point["weights"][str(i)] for i in range(2)])
            gross = float(weights.sum())
            assert 1.0 - 2e-6 <= gross <= 4.0 / 3.0 + 2e-6
            assert weights[0] <= 1.20 + 2e-6
            expected_return = float(weights @ mean_ret - max(gross - 1.0, 0.0) * borrow_rate)
            assert point["return"] == pytest.approx(expected_return, abs=5e-7)
            assert point["risk"] == pytest.approx(float(np.sqrt(weights @ cov @ weights)), abs=5e-7)

    @pytest.mark.parametrize(
        ("bounds", "groups", "expected_max"),
        [
            ([(0.0, 1.20), (0.0, 0.0)], None, 1.20),
            (
                [(0.0, 1.50), (0.0, 0.0)],
                [AssetGroup(name="Whole book", tickers=["A", "B"], max_weight=1.30)],
                1.30,
            ),
        ],
    )
    def test_cml_honors_explicit_leveraged_caps(self, bounds, groups, expected_max):
        mean_ret = np.array([0.20, 0.01])
        cov = np.diag([0.01, 0.50])
        cml = _compute_cml(
            mean_ret,
            cov,
            bounds,
            rf=0.0,
            max_leverage=1.50,
            borrow_rate=0.01,
            groups=groups,
            ticker_list=["A", "B"] if groups else None,
        )

        assert cml is not None
        _assert_cml_points_feasible(
            cml,
            mean_ret,
            cov,
            bounds,
            0.0,
            1.50,
            0.01,
            groups,
            ["A", "B"] if groups else None,
        )
        realised_max = cml["cml_points"][-1]["risk"] / cml["tangency"]["risk"]
        assert realised_max == pytest.approx(expected_max, abs=2e-5)


class TestForwardProjection:
    @pytest.fixture
    def proj_data(self):
        rng = np.random.default_rng(42)
        n = 120
        returns = rng.normal(0.005, 0.03, size=(n, 3))
        cpi = rng.normal(0.002, 0.001, size=n)
        weights = np.array([0.6, 0.2, 0.2])
        return returns, cpi, weights

    def test_percentile_ordering(self, proj_data):
        returns, cpi, weights = proj_data
        result = _forward_projection(
            returns,
            cpi,
            weights,
            100000.0,
            5,
            200,
            6,
            24,
            "annual",
        )
        pcts = result["percentiles"]
        for t in range(len(pcts["p50"])):
            assert pcts["p5"][t] <= pcts["p50"][t] <= pcts["p95"][t]

    def test_real_wealth_starts_at_initial(self, proj_data):
        returns, cpi, weights = proj_data
        cpi_pos = np.full_like(cpi, 0.01)
        initial = 100000.0
        result = _forward_projection(
            returns,
            cpi_pos,
            weights,
            initial,
            5,
            200,
            6,
            24,
            "annual",
        )
        for key in ["p5", "p10", "p25", "p50", "p75", "p90", "p95"]:
            assert result["percentiles"][key][0] == pytest.approx(initial, rel=1e-4), (
                f"{key}[0] should equal initial {initial}, got {result['percentiles'][key][0]}"
            )

    def test_output_length(self, proj_data):
        returns, cpi, weights = proj_data
        years = 5
        result = _forward_projection(
            returns,
            cpi,
            weights,
            100000.0,
            years,
            200,
            6,
            24,
            "annual",
        )
        expected_months = years * 12 + 1
        assert len(result["percentiles"]["p50"]) == expected_months
        assert result["projection_months"] == years * 12

    def test_short_weights_raise_until_short_accounting_exists(self, proj_data):
        returns, cpi, _weights = proj_data
        with pytest.raises(ValueError, match="short positions"):
            _forward_projection(
                returns,
                cpi,
                np.array([1.2, -0.3, 0.0]),
                100000.0,
                5,
                200,
                6,
                24,
                "annual",
                borrow_rate=0.035,
            )


class TestPortfolioOptimizerRun:
    @pytest.fixture(autouse=True)
    def _preserve_synthetic_data_boundary(self, monkeypatch):
        monkeypatch.setattr("server.features.strategy.optimizer.download_ticker", lambda *_args, **_kwargs: None)
        monkeypatch.setattr("server.features.strategy.optimizer.download_cpi", lambda *_args, **_kwargs: None)

    def test_random_seed_reproduces_bootstrap_allocation(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD", "EFA"],
            objective="sharpe",
            n_bootstrap=8,
            block_min=6,
            block_max=12,
            random_seed=9381,
            projection_years=0,
        )

        first = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)
        second = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert first["random_seed"] == 9381
        assert first["optimal_weights"] == second["optimal_weights"]

    @pytest.mark.parametrize(
        ("objective", "hrp_kappa", "clock_step", "expected"),
        [
            ("sharpe", 0.0, 0.04, [0, 3, 6, 7]),
            ("sharpe", 0.0, 0.11, [0, 1, 2, 3, 4, 5, 6, 7]),
            ("hrp", 1.5, 0.04, [0, 3, 6, 7]),
        ],
        ids=["michaud-coalesces-fast-iterations", "michaud-reports-each-slow-iteration", "return-tilted-hrp"],
    )
    def test_bootstrap_progress_uses_time_cadence(
        self, temp_data_dir, objective, hrp_kappa, clock_step, expected, monkeypatch
    ):
        clock = iter(index * clock_step for index in range(8))
        monkeypatch.setattr("server.features.strategy.optimizer.time.monotonic", lambda: next(clock))
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD", "EFA"],
            objective=objective,
            hrp_kappa=hrp_kappa,
            n_bootstrap=7,
            block_min=6,
            block_max=12,
            random_seed=9381,
            projection_years=0,
            compare_spy=False,
            compare_equal=False,
        )

        progress = [
            message["current"]
            for message in PortfolioOptimizer(temp_data_dir).run(cfg)
            if message.get("type") == "progress" and message.get("phase") == "optimize"
        ]

        assert progress == expected

    def test_accepted_near_market_neutral_hrp_serializes_undefined_sharpe(self, tmp_path):
        months = np.arange(120, dtype=float)
        signal = 5e-7 * np.sin(2 * np.pi * months / 12)
        common = 7e-11 * np.cos(2 * np.pi * months / 10)
        returns = np.column_stack(
            [
                0.001 + signal + common,
                0.001 - signal + common,
            ]
        )
        annual_cov = np.cov(returns, rowvar=False, ddof=1) * 12
        assert np.all(np.diag(annual_cov) > 1e-12)
        assert np.linalg.cond(annual_cov) < 1e10
        _write_price_csvs(tmp_path, ["SPY", "GLD"], returns)
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="hrp",
            projection_years=0,
            compare_spy=False,
            compare_equal=False,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        assert result["portfolio_stats"]["sharpe"] is None

    def test_start_end_year_filter_applies_to_optimizer_history(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="hrp",
            n_bootstrap=2,
            block_min=2,
            block_max=3,
            start_year=2000,
            end_year=2001,
            projection_years=0,
            compare_spy=False,
            compare_equal=False,
        )

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert result["history_months"] == 24
        assert result["history_start"] == "2000-01-31"
        assert result["history_end"] == "2001-12-31"
        assert all("2000-" <= d <= "2001-12-31" for d in result["dates"])

    def test_requested_spy_without_overlap_fails_loudly(self, tmp_path):
        _write_monthly_prices(tmp_path, "GLD", "1980-01-31", np.resize([0.009, 0.011], 36))
        _write_monthly_prices(tmp_path, "EFA", "1980-01-31", np.resize([0.004, 0.006, 0.005], 36))
        _write_monthly_prices(tmp_path, "SPY", "1990-01-31", np.full(12, 0.007))
        dates = pd.date_range("1980-01-31", periods=133, freq="ME")
        pd.DataFrame({"Date": dates, "CPI": np.full(len(dates), 100.0)}).to_csv(
            tmp_path / "inflation.csv",
            index=False,
        )
        cfg = OptimizerConfig(
            tickers=["GLD", "EFA"],
            objective="hrp",
            projection_years=0,
            compare_spy=True,
            compare_equal=False,
        )

        with pytest.raises(
            ValueError, match="Requested SPY comparison has fewer than 2 overlapping monthly observations"
        ):
            _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

    def test_comparisons_receive_configured_rebalance_threshold(self, temp_data_dir, monkeypatch):
        import server.features.strategy.optimizer as optimizer_module

        original_simulator = optimizer_module._simulate_portfolio
        observed_thresholds = []

        def recording_simulator(*args, **kwargs):
            observed_thresholds.append(kwargs.get("rebalance_threshold"))
            return original_simulator(*args, **kwargs)

        monkeypatch.setattr(optimizer_module, "_simulate_portfolio", recording_simulator)
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD", "EFA"],
            objective="hrp",
            rebalance="threshold",
            rebalance_threshold=0.037,
            compare_spy=True,
            compare_equal=True,
            projection_years=0,
        )

        _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert observed_thresholds == [0.037, 0.037, 0.037]

    def test_optimize_payload_uses_canonical_period_metadata(self, tmp_path):
        months = np.arange(24)
        returns = np.column_stack(
            [
                0.007 + 0.025 * np.sin(months * 0.8),
                0.005 + 0.018 * np.cos(months * 0.6),
            ]
        )
        _write_price_csvs(tmp_path, ["SPY", "GLD"], returns)
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="hrp",
            initial_amount=123_456.0,
            compare_spy=True,
            compare_equal=True,
            projection_years=0,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        expected_periods = [
            {"year": 2010, "months": 11, "is_partial": True},
            {"year": 2011, "months": 12, "is_partial": False},
            {"year": 2012, "months": 1, "is_partial": True},
        ]
        assert result["initial_amount"] == 123_456.0
        assert [
            {key: row[key] for key in ("year", "months", "is_partial")} for row in result["annual_returns"]
        ] == expected_periods
        assert [
            {key: row[key] for key in ("year", "months", "is_partial")} for row in result["annual_income"]
        ] == expected_periods
        for comparison in result["comparisons"].values():
            assert comparison["history_start"] == result["history_start"]
            assert comparison["history_end"] == result["history_end"]

    def test_identical_equal_allocation_comparison_matches_month_by_month(self, tmp_path):
        months = np.arange(72)
        returns = np.column_stack(
            [
                0.012 + 0.045 * np.sin(months * 0.9),
                0.008 + 0.035 * np.cos(months * 0.7),
            ]
        )
        _write_price_csvs(tmp_path, ["SPY", "GLD"], returns)
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="sharpe",
            n_bootstrap=6,
            block_min=4,
            block_max=10,
            random_seed=719,
            constraints=[
                AssetConstraint(ticker="SPY", min_weight=0.50, max_weight=0.50),
                AssetConstraint(ticker="GLD", min_weight=0.50, max_weight=0.50),
            ],
            rebalance="threshold",
            rebalance_threshold=0.005,
            rebalance_spread_pct=0.01,
            transaction_cost_fixed=2.0,
            compare_equal=True,
            projection_years=0,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        equal = result["comparisons"]["Equal Weight"]

        assert result["optimal_weights"]["SPY"]["weight"] == 0.50
        assert result["optimal_weights"]["GLD"]["weight"] == 0.50
        assert equal["wealth_nominal"] == result["wealth_nominal"]
        assert equal["wealth_real"] == result["wealth_real"]
        assert equal["drawdown"] == result["drawdown"]
        assert equal["stats"] == result["stats"]
        assert result["transaction_costs"] > 0
        assert sum(result["transaction_cost_breakdown_minor_units"].values()) == result["transaction_cost_minor_units"]
        assert equal["transaction_costs"] == result["transaction_costs"]
        assert equal["transaction_cost_breakdown"] == result["transaction_cost_breakdown"]
        assert equal["transaction_order_count"] == result["transaction_order_count"]

    def test_constant_return_history_fails_as_zero_variance(self, tmp_path):
        returns = np.full((60, 2), 0.01)
        _write_price_csvs(tmp_path, ["SPY", "GLD"], returns)
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="hrp",
            risk_free_rate=0.0,
            projection_years=0,
            compare_spy=False,
            compare_equal=False,
        )

        with pytest.raises(ValueError, match="zero-variance") as exc_info:
            _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        assert "'SPY'" in str(exc_info.value)
        assert "'GLD'" in str(exc_info.value)

    def test_sharpe_pipeline_rejects_cash_dominated_recommendation(self, tmp_path):
        months = np.arange(72)
        returns = np.column_stack(
            [
                -0.012 + 0.002 * np.sin(months * 0.71),
                -0.008 + 0.001 * np.cos(months * 0.83),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective="sharpe",
            risk_free_rate=0.04,
            n_bootstrap=6,
            block_min=4,
            block_max=8,
            random_seed=20260729,
            projection_years=0,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        assert result["optimal_weights"] == {}
        assert result["converged"] == 0
        assert result["error"] == "No optimizations converged"

    def test_kelly_pipeline_rejects_constraint_set_outside_log_domain(self, tmp_path):
        returns = np.column_stack(
            [
                np.linspace(-0.80, -0.70, 60),
                np.linspace(-0.75, -0.65, 60) + 0.01 * np.sin(np.arange(60)),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective="kelly",
            n_bootstrap=4,
            block_min=4,
            block_max=8,
            random_seed=20260729,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.12,
            groups=[
                AssetGroup(name="Exact A", tickers=["A"], budget=0.75),
                AssetGroup(name="Exact B", tickers=["B"], budget=0.75),
            ],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        assert result["converged"] == 0
        assert result["optimal_weights"] == {}
        assert result["error"] == "No optimizations converged"

    def test_bl_posterior_drives_reported_expected_return(self, tmp_path):
        rng = np.random.default_rng(20260509)
        returns = rng.normal([0.004, 0.003], [0.025, 0.018], size=(120, 2))
        _write_price_csvs(tmp_path, ["SPY", "GLD"], returns)
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="sharpe",
            n_bootstrap=20,
            block_min=6,
            block_max=12,
            projection_years=0,
            compare_spy=False,
            compare_equal=False,
            bl_views=[BLView(assets=[("SPY", 1.0)], q=0.50, confidence=0.95)],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        weights = np.array([result["optimal_weights"]["SPY"]["weight"], result["optimal_weights"]["GLD"]["weight"]])
        raw_expected = float(weights @ (returns.mean(axis=0) * 12.0))

        assert result["portfolio_stats"]["expected_return"] > raw_expected + 0.02
        assert result["bl_requested_view_count"] == 1
        assert result["bl_applied_view_count"] == 1
        assert result["return_model"] == "black_litterman"

    def test_tilted_hrp_display_order_uses_full_sample_bl_covariance(self, tmp_path):
        tickers = ["A", "B", "C", "D"]
        rng = np.random.default_rng(20260809)
        factor = rng.normal(0.004, 0.025, size=(180, 1))
        returns = factor @ np.array([[1.0, 0.8, -0.2, 0.1]]) + rng.normal(
            0.0,
            [0.010, 0.015, 0.020, 0.012],
            size=(180, 4),
        )
        _write_price_csvs(tmp_path, tickers, returns)
        views = [BLView(assets=[("A", 1.0), ("C", -1.0)], q=0.04, confidence=0.8)]
        cfg = OptimizerConfig(
            tickers=tickers,
            objective="hrp",
            hrp_kappa=1.5,
            n_bootstrap=7,
            block_min=6,
            block_max=12,
            random_seed=20260809,
            projection_years=0,
            compare_spy=False,
            compare_equal=False,
            bl_views=views,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        full_covariance = np.cov(returns, rowvar=False) * 12.0
        _mu_bl, full_bl_covariance = _apply_black_litterman(
            cov_annual=full_covariance,
            risk_free_rate=cfg.risk_free_rate,
            views=views,
            tickers=tickers,
            delta=cfg.bl_risk_aversion,
            tau=cfg.bl_tau,
        )
        _weights, expected_order = _hrp_weights(full_bl_covariance)

        assert result["cluster_order"] == expected_order.astype(int).tolist()

    def test_equal_shift_of_the_rate_and_an_absolute_view_keeps_the_black_litterman_weights(self, tmp_path):
        tickers = ["A", "B", "C"]
        returns = np.random.default_rng(20261116).normal(0.006, [0.030, 0.032, 0.034], size=(144, 3))
        _write_price_csvs(tmp_path, tickers, returns)

        def optimal_weights(rate, view_return):
            cfg = OptimizerConfig(
                tickers=tickers,
                objective="sharpe",
                n_bootstrap=20,
                block_min=6,
                block_max=12,
                random_seed=7,
                risk_free_rate=rate,
                projection_years=0,
                compare_spy=False,
                compare_equal=False,
                bl_views=[BLView(assets=[("A", 1.0)], q=view_return, confidence=0.3)],
            )
            result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
            return [result["optimal_weights"][ticker]["weight"] for ticker in tickers]

        low_rate = optimal_weights(0.02, 0.05)

        assert min(low_rate) > 0.2
        np.testing.assert_allclose(optimal_weights(0.05, 0.08), low_rate, atol=1e-4)

    @pytest.mark.parametrize("leverage_enabled", [False, True])
    def test_michaud_joint_uncertainty_preserves_multiasset_exact_group(self, temp_data_dir, leverage_enabled):
        tickers = ["SPY", "GLD", "EFA"]
        cfg = OptimizerConfig(
            tickers=tickers,
            objective="sharpe",
            n_bootstrap=12,
            block_min=6,
            block_max=12,
            projection_years=0,
            leverage_enabled=leverage_enabled,
            max_leverage=1.5,
            borrow_rate=0.01,
            groups=[
                AssetGroup(name="Risk target", tickers=["SPY", "EFA"], budget=0.70),
                AssetGroup(name="Auto remainder", tickers=["GLD"], budget=0.0),
            ],
        )
        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)
        vectors = _assert_joint_uncertainty_scenarios(
            result,
            tickers,
            exact_group_indices=[0, 2],
            exact_group_budget=0.70,
            gross_range=(1.0, 1.5) if leverage_enabled else (1.0, 1.0),
        )
        assert len({tuple(np.round(vector, 10)) for vector in vectors}) >= 2

    @pytest.mark.parametrize("objective", ["sharpe", "sortino"])
    @pytest.mark.parametrize("remainder_kind", ["zero_budget", "ungrouped"])
    def test_leveraged_ratio_absolute_budget_finds_superior_final_allocation(
        self,
        tmp_path,
        objective,
        remainder_kind,
    ):
        months = np.arange(120)
        returns = np.column_stack(
            [
                0.002 + 0.040 * np.sin(months * 0.91),
                0.018 + 0.020 * np.cos(months * 0.67),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        groups = [AssetGroup(name="Exact A", tickers=["A"], budget=0.50)]
        if remainder_kind == "zero_budget":
            groups.append(AssetGroup(name="Auto B", tickers=["B"], budget=0.0))
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective=objective,
            n_bootstrap=8,
            block_min=6,
            block_max=12,
            random_seed=20260728,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
            constraints=[AssetConstraint(ticker="A", max_weight=0.50)],
            groups=groups,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        vectors = _assert_joint_uncertainty_scenarios(
            result,
            ["A", "B"],
            exact_group_indices=[0],
            exact_group_budget=0.50,
            gross_range=(1.0, 1.5),
        )
        recommended = np.array([result["optimal_weights"][ticker]["weight"] for ticker in ("A", "B")])
        unleveraged = np.array([0.50, 0.50])

        def score(weights):
            net = returns @ weights - max(float(weights.sum()) - 1.0, 0.0) * cfg.borrow_rate / 12.0
            if objective == "sortino":
                return sortino_ratio(net, annualize=True)
            return float(np.mean(net) / np.std(net, ddof=1))

        assert recommended[0] == pytest.approx(0.50, abs=2e-6)
        assert recommended[1] > 0.75
        assert score(recommended) > score(unleveraged)
        assert all(vector[0] == pytest.approx(0.50, abs=2e-6) for vector in vectors)

    def test_leveraged_ratio_accepts_exhaustive_exact_budget_at_max_gross(self, tmp_path):
        months = np.arange(72)
        returns = np.column_stack(
            [
                0.008 + 0.030 * np.sin(months * 0.71),
                0.010 + 0.024 * np.cos(months * 0.83),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective="sharpe",
            n_bootstrap=4,
            block_min=4,
            block_max=8,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
            groups=[
                AssetGroup(name="Exact A", tickers=["A"], budget=0.75),
                AssetGroup(name="Exact B", tickers=["B"], budget=0.75),
            ],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        assert result.get("error") is None
        assert result["converged"] == 4
        assert result["optimal_weights"]["A"]["weight"] == pytest.approx(0.75, abs=2e-6)
        assert result["optimal_weights"]["B"]["weight"] == pytest.approx(0.75, abs=2e-6)
        for scenario in result["weight_uncertainty"]["scenarios"].values():
            assert scenario["gross_exposure"] == pytest.approx(1.50, abs=2e-6)
            assert scenario["weights"]["A"] == pytest.approx(0.75, abs=2e-6)
            assert scenario["weights"]["B"] == pytest.approx(0.75, abs=2e-6)

    @pytest.mark.parametrize("objective", ["sharpe", "kelly", "hrp", "cvar"])
    def test_leveraged_default_group_max_allows_exact_budget_above_one(self, temp_data_dir, objective):
        tickers = ["SPY", "GLD", "EFA"]
        cfg = OptimizerConfig(
            tickers=tickers,
            objective=objective,
            n_bootstrap=4,
            block_min=6,
            block_max=12,
            random_seed=20260729,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
            groups=[AssetGroup(name="Whole book", tickers=tickers, budget=1.25)],
        )

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)
        weights = np.array([result["optimal_weights"][ticker]["weight"] for ticker in tickers])

        assert weights.sum() == pytest.approx(1.25, abs=2e-6)
        assert result.get("error") is None

    @pytest.mark.parametrize(
        ("constraint_kind", "objective"),
        [("asset", "sharpe"), ("asset", "sortino"), ("group", "sortino"), ("group", "kelly"), ("group", "cvar")],
    )
    def test_leveraged_default_max_allows_minimum_above_one(self, temp_data_dir, constraint_kind, objective):
        cfg = OptimizerConfig(
            tickers=["SPY"],
            objective=objective,
            n_bootstrap=4,
            block_min=6,
            block_max=12,
            random_seed=20260729,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
        )
        if constraint_kind == "asset":
            cfg.constraints = [AssetConstraint(ticker="SPY", min_weight=1.2)]
        else:
            cfg.groups = [AssetGroup(name="Risk floor", tickers=["SPY"], min_weight=1.2)]

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert result["optimal_weights"]["SPY"]["weight"] >= 1.2 - 2e-6

    def test_single_asset_sharpe_request_pipeline_uses_net_financing_spread(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY"],
            objective="sharpe",
            n_bootstrap=4,
            block_min=6,
            block_max=12,
            random_seed=20260729,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.02,
            constraints=[AssetConstraint(ticker="SPY", min_weight=1.2)],
        )

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert result["optimal_weights"]["SPY"]["weight"] == pytest.approx(1.5, abs=2e-6)

    def test_optimizer_cml_uses_named_authoritative_weights(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="sharpe",
            n_bootstrap=2,
            block_min=6,
            block_max=12,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.02,
        )

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert result["cml"]["cml_points"]
        assert result["cml_status"] == {"available": True, "reason": None}
        assert set(result["cml"]["tangency"]["weights"]) == {"SPY", "GLD"}
        assert all(set(point["weights"]) == {"SPY", "GLD"} for point in result["cml"]["cml_points"])

    @pytest.mark.parametrize("objective", ["sortino", "kelly", "cvar"])
    def test_non_sharpe_pipeline_survives_unavailable_cml(self, tmp_path, objective):
        months = np.arange(72)
        returns = np.column_stack(
            [
                -0.004 + 0.015 * np.sin(months * 0.73),
                -0.002 + 0.010 * np.cos(months * 0.91),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective=objective,
            n_bootstrap=4,
            block_min=4,
            block_max=8,
            random_seed=20260729,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.03,
            risk_free_rate=0.08,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        assert result["converged"] == 4
        assert result["optimal_weights"]
        assert "cml" not in result
        assert result["cml_status"] == {
            "available": False,
            "reason": "no_positive_net_excess_return",
        }

    def test_sharpe_pipeline_still_fails_without_positive_net_excess(self, tmp_path):
        months = np.arange(72)
        returns = np.column_stack(
            [
                -0.004 + 0.015 * np.sin(months * 0.73),
                -0.002 + 0.010 * np.cos(months * 0.91),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective="sharpe",
            n_bootstrap=4,
            block_min=4,
            block_max=8,
            random_seed=20260729,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.03,
            risk_free_rate=0.08,
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        assert result["converged"] == 0
        assert result["error"] == "No optimizations converged"
        assert not result["optimal_weights"]

    @pytest.mark.parametrize("constraint_kind", ["asset_min", "group_min", "whole_budget", "exhaustive_budgets"])
    def test_optimizer_cml_survives_constraints_that_require_leverage(self, temp_data_dir, constraint_kind):
        tickers = ["SPY"] if constraint_kind == "asset_min" else ["SPY", "GLD"]
        cfg = OptimizerConfig(
            tickers=tickers,
            objective="sharpe",
            n_bootstrap=2,
            block_min=6,
            block_max=12,
            random_seed=20260729,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.02,
        )
        if constraint_kind == "asset_min":
            cfg.constraints = [AssetConstraint(ticker="SPY", min_weight=1.20)]
            expected_interval = (1.20, 1.50)
        elif constraint_kind == "group_min":
            cfg.groups = [AssetGroup(name="Risk floor", tickers=tickers, min_weight=1.20)]
            expected_interval = (1.20, 1.50)
        elif constraint_kind == "whole_budget":
            cfg.groups = [AssetGroup(name="Whole book", tickers=tickers, budget=1.25)]
            expected_interval = (1.25, 1.25)
        else:
            cfg.groups = [
                AssetGroup(name="Exact SPY", tickers=["SPY"], budget=0.75),
                AssetGroup(name="Exact GLD", tickers=["GLD"], budget=0.75),
            ]
            expected_interval = (1.50, 1.50)

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        cml = result["cml"]
        assert cml["cml_points"][0]["leverage"] == pytest.approx(expected_interval[0], abs=2e-6)
        assert cml["cml_points"][-1]["leverage"] == pytest.approx(expected_interval[1], abs=2e-6)
        for marker in [cml["tangency"], *cml["cml_points"]]:
            assert set(marker["weights"]) == set(tickers)
            assert sum(marker["weights"].values()) == pytest.approx(marker["leverage"], abs=2e-6)
            if constraint_kind == "asset_min":
                assert marker["weights"]["SPY"] >= 1.20 - 2e-6
            elif constraint_kind == "group_min":
                assert sum(marker["weights"].values()) >= 1.20 - 2e-6
            elif constraint_kind == "whole_budget":
                assert sum(marker["weights"].values()) == pytest.approx(1.25, abs=2e-6)
            else:
                assert marker["weights"]["SPY"] == pytest.approx(0.75, abs=2e-6)
                assert marker["weights"]["GLD"] == pytest.approx(0.75, abs=2e-6)

    def test_optimizer_rejects_inconsistent_above_one_constraints(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY"],
            objective="sharpe",
            n_bootstrap=2,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            constraints=[AssetConstraint(ticker="SPY", min_weight=1.20)],
            groups=[AssetGroup(name="Conflicting cap", tickers=["SPY"], max_weight=1.10)],
        )

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert result["converged"] == 0
        assert result["error"] == "No optimizations converged"

    @pytest.mark.parametrize("constraint_kind", ["asset_min", "group_min", "group_budget"])
    def test_unleveraged_default_max_fails_after_effective_bound_resolution(self, temp_data_dir, constraint_kind):
        cfg = OptimizerConfig(tickers=["SPY"], objective="kelly", n_bootstrap=2, projection_years=0)
        if constraint_kind == "asset_min":
            cfg.constraints = [AssetConstraint(ticker="SPY", min_weight=1.2)]
        elif constraint_kind == "group_min":
            cfg.groups = [AssetGroup(name="Risk floor", tickers=["SPY"], min_weight=1.2)]
        else:
            cfg.groups = [AssetGroup(name="Whole book", tickers=["SPY"], budget=1.25)]

        with pytest.raises(ValueError, match="effective"):
            _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

    def test_explicit_group_cap_remains_binding_during_structural_resolution(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY"],
            objective="kelly",
            n_bootstrap=2,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            groups=[AssetGroup(name="Capped", tickers=["SPY"], budget=1.25, max_weight=1.2)],
        )

        with pytest.raises(ValueError, match="min/max bounds"):
            _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

    @pytest.mark.parametrize("objective", ["sharpe", "sortino", "kelly", "cvar"])
    def test_leveraged_objective_and_uncertainty_honor_explicit_caps_above_one(self, tmp_path, objective):
        months = np.arange(120)
        if objective == "cvar":
            returns = np.column_stack(
                [
                    0.020 + 0.005 * np.sin(months * 0.91),
                    0.004 + 0.002 * np.cos(months * 0.67),
                ]
            )
        else:
            returns = np.column_stack(
                [
                    0.018 + 0.030 * np.sin(months * 0.91),
                    0.004 + 0.020 * np.cos(months * 0.67),
                ]
            )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective=objective,
            n_bootstrap=8,
            block_min=6,
            block_max=12,
            random_seed=20260728,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.005,
            risk_free_rate=0.0,
            constraints=[AssetConstraint(ticker="A", max_weight=1.20)],
            groups=[AssetGroup(name="Whole book", tickers=["A", "B"], max_weight=1.35)],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        vectors = [
            np.array([result["optimal_weights"][ticker]["weight"] for ticker in ("A", "B")]),
            *[
                np.array([scenario["weights"][ticker] for ticker in ("A", "B")])
                for scenario in result["weight_uncertainty"]["scenarios"].values()
            ],
        ]

        for weights in vectors:
            assert 1.0 - 2e-6 <= weights.sum() <= 1.35 + 2e-6
            assert weights[0] <= 1.20 + 2e-6

    @pytest.mark.parametrize("objective", ["sharpe", "sortino"])
    def test_ratio_objectives_enforce_sub_one_caps_in_final_weight_space(self, tmp_path, objective):
        months = np.arange(180)
        returns = np.column_stack(
            [
                0.022 + 0.018 * np.sin(months * 0.91),
                0.010 + 0.025 * np.cos(months * 0.67),
                0.009 + 0.022 * np.sin(months * 0.43 + 0.2),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B", "C"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B", "C"],
            objective=objective,
            n_bootstrap=8,
            block_min=6,
            block_max=12,
            random_seed=123,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.04,
            constraints=[AssetConstraint(ticker="A", max_weight=0.40)],
            groups=[AssetGroup(name="Whole book", tickers=["A", "B", "C"], max_weight=1.35)],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        vectors = [
            np.array([result["optimal_weights"][ticker]["weight"] for ticker in ("A", "B", "C")]),
            *[
                np.array([scenario["weights"][ticker] for ticker in ("A", "B", "C")])
                for scenario in result["weight_uncertainty"]["scenarios"].values()
            ],
        ]

        for weights in vectors:
            assert weights[0] <= 0.40 + 2e-6
            assert 1.0 - 2e-6 <= weights.sum() <= 1.35 + 2e-6

    def test_aggregate_minimum_is_optimized_in_final_weight_space(self, tmp_path):
        months = np.arange(180)
        returns = np.column_stack(
            [
                0.025 + 0.012 * np.sin(months * 0.91),
                -0.002 + 0.080 * np.cos(months * 0.67),
                -0.003 + 0.070 * np.sin(months * 0.43 + 0.2),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B", "C"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B", "C"],
            objective="sharpe",
            n_bootstrap=8,
            block_min=6,
            block_max=12,
            random_seed=123,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.005,
            risk_free_rate=0.04,
            groups=[AssetGroup(name="Defensive floor", tickers=["B", "C"], min_weight=0.40)],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        weights = {ticker: result["optimal_weights"][ticker]["weight"] for ticker in ("A", "B", "C")}

        assert sum(weights.values()) == pytest.approx(1.50, abs=2e-6)
        assert weights["B"] + weights["C"] == pytest.approx(0.40, abs=2e-6)

    @pytest.mark.parametrize("hrp_kappa", [0.0, 1.5])
    def test_leveraged_hrp_exact_and_auto_groups_optimize_residual_gross(self, tmp_path, hrp_kappa):
        months = np.arange(120)
        returns = np.column_stack(
            [
                0.002 + 0.040 * np.sin(months * 0.91),
                0.018 + 0.020 * np.cos(months * 0.67),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective="hrp",
            hrp_kappa=hrp_kappa,
            n_bootstrap=8,
            block_min=6,
            block_max=12,
            random_seed=20260728,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
            groups=[
                AssetGroup(name="Exact A", tickers=["A"], budget=0.50),
                AssetGroup(name="Auto B", tickers=["B"], budget=0.0),
            ],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        recommended = np.array([result["optimal_weights"][ticker]["weight"] for ticker in ("A", "B")])

        assert recommended[0] == pytest.approx(0.50, abs=2e-6)
        assert recommended[1] > 0.50
        assert 1.0 < recommended.sum() <= 1.50 + 2e-6
        if hrp_kappa > 0:
            for scenario in result["weight_uncertainty"]["scenarios"].values():
                assert scenario["weights"]["A"] == pytest.approx(0.50, abs=2e-6)
                assert 1.0 <= scenario["gross_exposure"] <= 1.50 + 2e-6

    @pytest.mark.parametrize("hrp_kappa", [0.0, 1.5])
    def test_leveraged_hrp_exhaustive_exact_budgets_fix_gross_above_one(self, tmp_path, hrp_kappa):
        months = np.arange(72)
        returns = np.column_stack(
            [
                0.008 + 0.030 * np.sin(months * 0.71),
                0.010 + 0.024 * np.cos(months * 0.83),
            ]
        )
        _write_price_csvs(tmp_path, ["A", "B"], returns)
        cfg = OptimizerConfig(
            tickers=["A", "B"],
            objective="hrp",
            hrp_kappa=hrp_kappa,
            n_bootstrap=4,
            block_min=4,
            block_max=8,
            projection_years=0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
            groups=[
                AssetGroup(name="Exact A", tickers=["A"], budget=0.75),
                AssetGroup(name="Exact B", tickers=["B"], budget=0.75),
            ],
        )

        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)

        assert result["optimal_weights"]["A"]["weight"] == pytest.approx(0.75, abs=2e-6)
        assert result["optimal_weights"]["B"]["weight"] == pytest.approx(0.75, abs=2e-6)
        if hrp_kappa > 0:
            for scenario in result["weight_uncertainty"]["scenarios"].values():
                assert scenario["gross_exposure"] == pytest.approx(1.50, abs=2e-6)

    @pytest.mark.parametrize("leverage_enabled", [False, True])
    def test_tilted_hrp_joint_uncertainty_preserves_multiasset_exact_group(self, temp_data_dir, leverage_enabled):
        tickers = ["SPY", "GLD", "EFA"]
        cfg = OptimizerConfig(
            tickers=tickers,
            objective="hrp",
            hrp_kappa=1.5,
            n_bootstrap=12,
            block_min=6,
            block_max=12,
            random_seed=20260728,
            projection_years=0,
            leverage_enabled=leverage_enabled,
            max_leverage=1.5,
            borrow_rate=0.01,
            groups=[
                AssetGroup(name="Risk target", tickers=["SPY", "EFA"], budget=0.70),
                AssetGroup(name="Auto remainder", tickers=["GLD"], budget=0.0),
            ],
        )
        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)
        vectors = _assert_joint_uncertainty_scenarios(
            result,
            tickers,
            exact_group_indices=[0, 2],
            exact_group_budget=0.70,
            gross_range=(1.0, 1.5) if leverage_enabled else (1.0, 1.0),
        )
        assert len({tuple(np.round(vector, 10)) for vector in vectors}) >= 2

    def test_direct_hrp_asset_constraint_fails_before_projection(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="hrp",
            constraints=[AssetConstraint(ticker="SPY", max_weight=0.50)],
        )
        with pytest.raises(ValueError, match="HRP does not support"):
            _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

    def test_direct_exhaustive_group_budget_infeasibility_fails_loudly(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD", "EFA"],
            objective="sharpe",
            n_bootstrap=2,
            groups=[
                AssetGroup(name="First", tickers=["SPY"], budget=0.30),
                AssetGroup(name="Second", tickers=["GLD", "EFA"], budget=0.30),
            ],
        )
        with pytest.raises(ValueError, match="incompatible with required gross exposure"):
            _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

    def test_zero_downside_sortino_serializes_as_none(self, tmp_path):
        months = np.arange(72)
        returns = np.column_stack(
            [
                0.010 + 0.002 * np.sin(months),
                0.008 + 0.0015 * np.cos(months * 0.7),
            ]
        )
        _write_price_csvs(tmp_path, ["SPY", "GLD"], returns)
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="hrp",
            projection_years=0,
        )
        result = _run_optimizer(PortfolioOptimizer(str(tmp_path)), cfg)
        assert result["portfolio_stats"]["sortino"] is None
        assert result["stats"]["sortino"] is None

    def test_optimizer_leverage_stats_include_maintenance_margin(self, temp_data_dir):
        cfg = OptimizerConfig(
            tickers=["SPY", "GLD"],
            objective="hrp",
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.035,
            maintenance_margin=0.40,
            projection_years=0,
            compare_spy=False,
            compare_equal=False,
        )

        result = _run_optimizer(PortfolioOptimizer(temp_data_dir), cfg)

        assert result["leverage_stats"]["maintenance_margin"] == 0.40


class TestLeverageLineSearch:
    @pytest.fixture
    def returns_and_weights(self):
        rng = np.random.default_rng(42)
        returns = rng.normal(0.008, 0.03, size=(240, 3))
        weights = np.array([0.5, 0.3, 0.2])
        return returns, weights

    def test_returns_one_when_borrow_too_high(self, returns_and_weights):
        returns, weights = returns_and_weights
        L = _leverage_line_search(
            returns,
            weights,
            max_leverage=2.0,
            borrow_rate=0.50,
            risk_free_rate=0.04,
            criterion="sharpe",
        )
        assert L == 1.0

    def test_leverages_when_profitable(self, returns_and_weights):
        returns, weights = returns_and_weights
        L = _leverage_line_search(
            returns,
            weights,
            max_leverage=2.0,
            borrow_rate=0.02,
            risk_free_rate=0.04,
            criterion="sharpe",
        )
        assert L > 1.0

    def test_asset_cap_limits_final_leverage_ray(self, returns_and_weights):
        returns, _ = returns_and_weights
        weights = np.array([0.50, 0.30, 0.20])
        leverage = _leverage_line_search(
            returns,
            weights,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
            bounds=[(0.0, 0.50), (0.0, 1.0), (0.0, 1.0)],
        )
        assert leverage == 1.0
        assert np.all(weights * leverage <= np.array([0.50, 1.0, 1.0]) + 1e-12)

    def test_exact_group_budget_limits_final_leverage_ray(self, returns_and_weights):
        returns, _ = returns_and_weights
        weights = np.array([0.30, 0.40, 0.30])
        groups = [AssetGroup(name="Exact", tickers=["A"], budget=0.30)]
        leverage = _leverage_line_search(
            returns,
            weights,
            max_leverage=1.5,
            borrow_rate=0.01,
            risk_free_rate=0.0,
            bounds=[(0.0, 1.5)] * 3,
            groups=groups,
            ticker_list=["A", "B", "C"],
        )
        assert leverage == 1.0

    def test_undefined_sortino_has_no_optimal_leverage(self):
        returns = np.full((24, 2), 0.01)
        leverage = _leverage_line_search(
            returns,
            np.array([0.5, 0.5]),
            max_leverage=1.5,
            borrow_rate=0.0,
            risk_free_rate=0.0,
            criterion="sortino",
        )
        assert leverage is None


class TestTwoPhase:
    @pytest.fixture
    def assets_with_returns(self):
        rng = np.random.default_rng(42)
        mean_ret = np.array([0.10, 0.06, 0.08])
        cov = np.array(
            [
                [0.04, 0.01, 0.015],
                [0.01, 0.02, 0.005],
                [0.015, 0.005, 0.03],
            ]
        )
        returns_matrix = rng.multivariate_normal(mean_ret / 12, cov / 12, size=240)
        return mean_ret, cov, returns_matrix

    def test_leveraged_sortino_at_least_as_good(self, assets_with_returns):
        from server.features.strategy.backtest import sortino_ratio

        mean_ret, cov, returns_matrix = assets_with_returns
        bounds_unlev = [(0.0, 1.0)] * 3
        w = _optimize_single(
            mean_ret,
            cov,
            0.04,
            bounds_unlev,
            "sortino",
            returns_matrix=returns_matrix,
        )
        assert w is not None
        w = w / w.sum()

        port_unlev = returns_matrix @ w
        sortino_unlev = sortino_ratio(port_unlev, annualize=True)

        best_L = _leverage_line_search(
            returns_matrix,
            w,
            max_leverage=1.5,
            borrow_rate=0.03,
            risk_free_rate=0.04,
            criterion="sortino",
        )
        port_lev = returns_matrix @ w * best_L
        borrow_monthly = 0.03 / 12 * (best_L - 1.0)
        sortino_lev = sortino_ratio(port_lev - borrow_monthly, annualize=True)

        assert sortino_lev >= sortino_unlev - 1e-6


class TestDynamicLeverageProjection:
    @pytest.fixture
    def proj_data(self):
        rng = np.random.default_rng(42)
        n = 120
        returns = rng.normal(0.005, 0.03, size=(n, 3))
        cpi = rng.normal(0.002, 0.001, size=n)
        return returns, cpi

    def test_leveraged_projection_has_stats(self, proj_data):
        returns, cpi = proj_data
        weights = np.array([0.6, 0.3, 0.6])
        result = _forward_projection(
            returns,
            cpi,
            weights,
            100000.0,
            5,
            200,
            6,
            24,
            "annual",
            borrow_rate=0.06,
            maintenance_margin=0.25,
        )
        assert "mc_leverage_stats" in result
        assert "margin_call_probability" in result["mc_leverage_stats"]

    def test_unleveraged_no_leverage_stats(self, proj_data):
        returns, cpi = proj_data
        weights = np.array([0.6, 0.2, 0.2])
        result = _forward_projection(
            returns,
            cpi,
            weights,
            100000.0,
            5,
            200,
            6,
            24,
            "annual",
        )
        assert "mc_leverage_stats" not in result

    def test_ruin_threshold_is_less_than_one_currency_unit(self):
        result = _forward_projection(
            np.array([[-0.50]]),
            np.array([0.0]),
            np.array([1.0]),
            1.0,
            1,
            4,
            1,
            1,
            "none",
            seed=7,
        )

        assert result["ruin_rate"] == 1.0

    @pytest.mark.parametrize(
        ("projection_years", "expected_months"),
        [
            (1, [0, 5, 10, 12]),
            (5, list(range(0, 61, 5))),
        ],
        ids=["terminal-appended", "divisible-terminal-preserved"],
    )
    def test_sample_paths_use_explicit_months_and_exact_terminal(self, proj_data, projection_years, expected_months):
        returns, cpi = proj_data
        result = _forward_projection(
            returns,
            cpi,
            np.array([0.50, 0.30, 0.20]),
            100000.0,
            projection_years,
            1,
            6,
            24,
            "annual",
            seed=20260729,
        )

        assert result["sample_path_months"] == expected_months
        assert len(result["sample_paths"]) == 1
        assert result["sample_paths"][0] == [result["percentiles"]["p50"][month] for month in expected_months]


class TestBugAIntraMonthSafeDivide:
    def test_intra_month_proxy_wipeout_detected(self):
        rng = np.random.default_rng(42)
        n = 120
        returns = rng.normal(0.005, 0.03, size=(n, 3))
        returns[10] = [-0.40, -0.40, -0.40]
        cpi = rng.normal(0.002, 0.001, size=n)
        weights = np.array([0.8, 0.4, 0.8])

        result = _forward_projection(
            returns,
            cpi,
            weights,
            100000.0,
            10,
            500,
            6,
            24,
            "annual",
            borrow_rate=0.06,
            maintenance_margin=0.25,
            intra_month_proxy=True,
            intra_month_multiplier=3.0,
        )
        stats = result.get("mc_leverage_stats", {})
        assert stats.get("margin_call_probability", 0) > 0, (
            "Intra-month proxy should detect margin calls with extreme crashes"
        )


class TestForwardProjectionUnleveragedSpread:
    @staticmethod
    def test_one_asset_projection_charges_only_the_initial_purchase_spread():
        returns = np.full((24, 1), 0.01)
        cpi = np.zeros(24)
        weights = np.array([1.0])
        common = dict(
            returns=returns,
            cpi_monthly=cpi,
            weights=weights,
            initial_amount=100000.0,
            projection_years=2,
            n_simulations=20,
            block_min=12,
            block_max=12,
            rebalance="annual",
            borrow_rate=0.0,
            seed=42,
        )
        res_free = _forward_projection(**common, rebalance_spread_pct=0.0)
        res_cost = _forward_projection(**common, rebalance_spread_pct=0.01)

        expected_initial_cost = 100000.0 * 0.01 / 1.01
        assert res_cost["transaction_cost_summary"]["p50"] == pytest.approx(expected_initial_cost, abs=0.01)
        assert res_cost["percentiles"]["p50"][-1] < res_free["percentiles"]["p50"][-1]

    @staticmethod
    def test_projection_reports_fixed_fee_without_inventing_terminal_liquidation():
        result = _forward_projection(
            returns=np.zeros((12, 1)),
            cpi_monthly=np.zeros(12),
            weights=np.array([1.0]),
            initial_amount=100.0,
            projection_years=1,
            n_simulations=10,
            block_min=6,
            block_max=6,
            rebalance="none",
            transaction_cost_fixed=2.0,
            seed=42,
        )

        assert result["percentiles"]["p50"][-1] == 98.0
        assert result["transaction_cost_summary"] == {
            "mean": 2.0,
            "p10": 2.0,
            "p50": 2.0,
            "p90": 2.0,
            "mean_spread": 0.0,
            "mean_fixed": 2.0,
            "mean_order_count": 1.0,
        }


class TestForwardProjectionParity:
    @staticmethod
    def _common(rng_seed=11):
        rng = np.random.default_rng(rng_seed)
        n = 120
        returns = rng.normal(0.006, 0.035, size=(n, 3))
        cpi = rng.normal(0.002, 0.001, size=n)
        weights = np.array([0.6, 0.3, 0.6])
        return dict(
            returns=returns,
            cpi_monthly=cpi,
            weights=weights,
            initial_amount=100_000.0,
            projection_years=8,
            n_simulations=300,
            block_min=6,
            block_max=24,
            borrow_rate=0.035,
            maintenance_margin=0.25,
        )

    def test_leverage_history_percentiles_returned_when_leveraged(self):
        common = self._common()
        result = _forward_projection(rebalance="annual", seed=7, **common)
        stats = result.get("mc_leverage_stats", {})
        assert "leverage_history_percentiles" in stats
        pcts = stats["leverage_history_percentiles"]
        for k in ("p10", "p50", "p90", "mean", "max_observed"):
            assert k in pcts, f"missing percentile key: {k}"
        n_m = common["projection_years"] * 12 + 1
        assert len(pcts["p10"]) == n_m
        assert len(pcts["p50"]) == n_m
        assert len(pcts["p90"]) == n_m
        assert pcts["p50"][0] == 1.5
        assert pcts["mean"][0] == 1.5
        for i in range(n_m):
            assert pcts["p10"][i] <= pcts["p50"][i] <= pcts["p90"][i]

    def test_threshold_rebalance_keeps_leverage_near_target(self):
        common = self._common()

        res_threshold = _forward_projection(
            rebalance="threshold",
            rebalance_threshold=0.02,
            seed=7,
            **common,
        )
        res_none = _forward_projection(rebalance="none", seed=7, **common)

        mid = (common["projection_years"] * 12) // 2
        med_thresh = res_threshold["mc_leverage_stats"]["leverage_history_percentiles"]["p50"][mid]
        med_none = res_none["mc_leverage_stats"]["leverage_history_percentiles"]["p50"][mid]
        target = 1.5

        drift_thresh = abs(med_thresh - target) if med_thresh > 0 else target
        drift_none = abs(med_none - target) if med_none > 0 else target
        assert drift_thresh < drift_none, (
            f"Threshold rebalance should track target more tightly: "
            f"thresh={med_thresh:.3f} (drift {drift_thresh:.3f}) "
            f"vs none={med_none:.3f} (drift {drift_none:.3f})"
        )

    def test_threshold_wipeout_avoids_invalid_division_warnings(self):
        history = np.full((12, 1), -0.80)

        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            result = _forward_projection(
                returns=history,
                cpi_monthly=np.zeros(12),
                weights=np.array([1.9]),
                initial_amount=100_000.0,
                projection_years=1,
                n_simulations=4,
                block_min=12,
                block_max=12,
                rebalance="threshold",
                borrow_rate=0.03,
                maintenance_margin=0.25,
                margin_call_action="deleverage",
                intra_month_proxy=True,
                rebalance_threshold=0.10,
                seed=7,
            )

        assert result["ruin_rate"] == 1.0
        assert result["percentiles"]["p50"][1:] == [0.0] * 12
        assert result["mc_leverage_stats"]["leverage_history_percentiles"]["p50"][1:] == [0.0] * 12

    def test_zero_weight_annual_projection_is_warning_free(self):
        history = np.zeros((12, 2))

        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            result = _forward_projection(
                returns=history,
                cpi_monthly=np.zeros(12),
                weights=np.array([1.0, 0.0]),
                initial_amount=100_000.0,
                projection_years=1,
                n_simulations=4,
                block_min=12,
                block_max=12,
                rebalance="annual",
                rebalance_spread_pct=0.001,
                seed=7,
            )

        assert result["ruin_rate"] == 0.0
        assert result["percentiles"]["p50"] == [100_000.0] + [99_900.1] * 12

    def test_rate_stress_returns_three_scenarios_when_leveraged(self):
        common = self._common()
        result = _forward_projection(
            rebalance="annual",
            rate_stress=True,
            seed=7,
            **common,
        )
        assert "rate_stress" in result, "rate_stress flag must surface a result block"
        stress = result["rate_stress"]
        assert set(stress.keys()) == {"base", "+200bps", "+400bps"}
        rates = [stress["base"]["rate"], stress["+200bps"]["rate"], stress["+400bps"]["rate"]]
        assert rates == sorted(rates), f"rates must be monotone: {rates}"
        assert abs(rates[1] - rates[0] - 0.02) < 1e-9
        assert abs(rates[2] - rates[0] - 0.04) < 1e-9
        for label, body in stress.items():
            for k in (
                "rate",
                "p50_final",
                "p10_final",
                "p90_final",
                "transaction_cost_p50",
                "ruin_rate",
                "margin_call_probability",
            ):
                assert k in body, f"{label} missing key {k}"
        assert stress["base"]["p50_final"] == result["percentiles"]["p50"][-1]

    def test_leveraged_spread_cost_basis_matches_backtest_gross_resize(self):
        n = 12
        returns = np.full((n, 2), 0.02)
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.75])
        initial = 100_000.0

        backtest_wealth, _, _, _, backtest_accounting, _ = _simulate_portfolio(
            returns,
            returns,
            cpi,
            weights,
            initial,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.03,
            rebalance_spread_pct=0.01,
            transaction_cost_fixed=2.0,
        )
        projection = _forward_projection(
            returns=returns,
            cpi_monthly=cpi,
            weights=weights,
            initial_amount=initial,
            projection_years=1,
            n_simulations=1,
            block_min=12,
            block_max=12,
            rebalance="annual",
            borrow_rate=0.03,
            rebalance_spread_pct=0.01,
            transaction_cost_fixed=2.0,
            seed=7,
        )

        np.testing.assert_allclose(
            np.asarray(projection["percentiles"]["p50"][1:]),
            np.round(backtest_wealth, 2),
            rtol=0,
            atol=0.01,
        )
        assert projection["transaction_cost_summary"]["p50"] == backtest_accounting["transaction_costs"]

    def test_rate_stress_silent_when_unleveraged(self):
        rng = np.random.default_rng(15)
        n = 100
        returns = rng.normal(0.006, 0.03, size=(n, 3))
        cpi = rng.normal(0.002, 0.001, size=n)
        result = _forward_projection(
            returns=returns,
            cpi_monthly=cpi,
            weights=np.array([0.5, 0.3, 0.2]),
            initial_amount=100_000.0,
            projection_years=4,
            n_simulations=150,
            block_min=6,
            block_max=24,
            rebalance="annual",
            borrow_rate=0.035,
            rate_stress=True,
            seed=7,
        )
        assert "rate_stress" not in result

    def test_rate_stress_increasing_rate_reduces_final_wealth(self):
        common = self._common()
        result = _forward_projection(
            rebalance="annual",
            rate_stress=True,
            seed=7,
            **common,
        )
        s = result["rate_stress"]
        med_base = s["base"]["p50_final"]
        med_200 = s["+200bps"]["p50_final"]
        med_400 = s["+400bps"]["p50_final"]
        assert med_400 < med_base, f"+400bps median ({med_400:.0f}) should be below base ({med_base:.0f})"
        assert med_200 <= med_base, f"+200bps median ({med_200:.0f}) should be at or below base ({med_base:.0f})"

    def test_leverage_history_records_final_month_end_state(self):
        n = 12
        returns = np.full((n, 2), 0.02)
        cpi = np.zeros(n)
        result = _forward_projection(
            returns=returns,
            cpi_monthly=cpi,
            weights=np.array([0.75, 0.75]),
            initial_amount=100000.0,
            projection_years=1,
            n_simulations=1,
            block_min=12,
            block_max=12,
            rebalance="annual",
            borrow_rate=0.03,
            seed=7,
        )
        lev_12 = result["mc_leverage_stats"]["leverage_history_percentiles"]["p50"][12]
        assert lev_12 == pytest.approx(1.5, abs=1e-8)


def test_forward_projection_first_return_uses_equity_after_purchase_costs():
    returns = np.random.default_rng(11).normal(-0.012, 0.0004, (240, 3))
    cpi = np.random.default_rng(11).normal(0.002, 0.002, 240)

    result = _forward_projection(
        returns,
        cpi,
        np.array([0.5, 0.3, 0.2]) * 2.4,
        100_000.0,
        10,
        400,
        6,
        24,
        "annual",
        borrow_rate=0.06,
        maintenance_margin=0.4,
        intra_month_proxy=True,
        margin_call_action="deleverage",
        rebalance_spread_pct=0.004,
        rate_stress=True,
        seed=7,
    )

    assert result["rate_stress"]["+400bps"]["p50_final"] == 8951.55


class TestEmpiricalCVaR:
    def test_uniform_returns_no_tail(self):
        returns = np.full(100, 0.01)
        cvar = _empirical_cvar(returns, alpha=0.05)
        assert abs(cvar - (-0.01)) < 1e-10

    def test_empty_returns_fail_loud_before_serialization(self):
        with pytest.raises(ValueError, match="empty return history"):
            _empirical_cvar(np.array([]), alpha=0.05)

    def test_ceil_tail_size(self):
        returns = np.array([-0.10, -0.05, -0.03, -0.02] + [0.0] * 46, dtype=float)
        cvar = _empirical_cvar(returns, alpha=0.05)
        assert abs(cvar - 0.06) < 1e-10


class TestCVaROptimization:
    @pytest.fixture
    def returns_with_fat_tail(self):
        rng = np.random.default_rng(2026)
        n_months = 240
        a = rng.normal(0.007, 0.03, size=n_months)
        b = 0.012 + 0.025 * rng.standard_t(df=3, size=n_months)
        return np.column_stack([a, b])

    def test_cvar_chooses_lower_tail(self, returns_with_fat_tail):
        sample = returns_with_fat_tail
        mean_annual = np.mean(sample, axis=0) * 12
        cov_annual = np.cov(sample, rowvar=False) * 12
        bounds = [(0.0, 1.0)] * 2
        w = _optimize_single(
            mean_annual,
            cov_annual,
            rf=0.04,
            bounds=bounds,
            objective="cvar",
            returns_matrix=sample,
            cvar_alpha=0.05,
        )
        assert w is not None
        assert abs(np.sum(w) - 1.0) < 1e-6
        cvar_opt = _empirical_cvar(sample @ w, alpha=0.05)
        cvar_5050 = _empirical_cvar(sample @ np.array([0.5, 0.5]), alpha=0.05)
        assert cvar_opt <= cvar_5050 + 1e-4, (
            f"CVaR-optimised tail ({cvar_opt:.4f}) should not exceed 50/50 tail ({cvar_5050:.4f})"
        )

    def test_cvar_underweights_fat_tail_asset(self, returns_with_fat_tail):
        sample = returns_with_fat_tail
        mean_annual = np.mean(sample, axis=0) * 12
        cov_annual = np.cov(sample, rowvar=False) * 12
        bounds = [(0.0, 1.0)] * 2
        w_cvar = _optimize_single(
            mean_annual,
            cov_annual,
            rf=0.04,
            bounds=bounds,
            objective="cvar",
            returns_matrix=sample,
            cvar_alpha=0.05,
        )
        w_sharpe = _optimize_single(
            mean_annual,
            cov_annual,
            rf=0.04,
            bounds=bounds,
            objective="sharpe",
        )
        assert w_cvar is not None and w_sharpe is not None
        assert w_cvar[1] <= w_sharpe[1] + 1e-6, (
            f"CVaR weight on B ({w_cvar[1]:.4f}) should be ≤ Sharpe weight "
            f"on B ({w_sharpe[1]:.4f}) when B is the fat-tailed asset"
        )

    def test_cvar_returns_none_without_returns_matrix(self):
        mean_ret = np.array([0.08, 0.06])
        cov = np.eye(2) * 0.04
        bounds = [(0.0, 1.0)] * 2
        w = _optimize_single(mean_ret, cov, 0.04, bounds, "cvar", returns_matrix=None)
        assert w is None

    def test_cvar_returns_none_with_zero_row_returns_matrix(self):
        mean_ret = np.array([0.08, 0.06])
        cov = np.eye(2) * 0.04
        bounds = [(0.0, 1.0)] * 2
        w = _optimize_single(mean_ret, cov, 0.04, bounds, "cvar", returns_matrix=np.empty((0, 2)))
        assert w is None

    def test_single_asset_cvar_returns_true_constrained_minimizer(self):
        returns_matrix = np.resize(np.array([-0.08, -0.04, 0.01, 0.02]), (120, 1))
        weights = _optimize_single(
            np.array([-0.27]),
            np.array([[0.018]]),
            0.0,
            [(0.0, 1.60)],
            "cvar",
            returns_matrix=returns_matrix,
            groups=[AssetGroup(name="Risk floor", tickers=["A"], min_weight=1.20, max_weight=1.60)],
            ticker_list=["A"],
            leverage_range=(1.0, 1.80),
            borrow_rate=0.03,
            cvar_alpha=0.25,
        )

        assert weights is not None
        assert weights[0] == pytest.approx(1.20, abs=1e-12)
        candidate_values = [
            _empirical_cvar(returns_matrix[:, 0] * weight - max(weight - 1.0, 0.0) * 0.03 / 12.0, 0.25)
            for weight in (1.20, 1.40, 1.60)
        ]
        assert candidate_values[0] < candidate_values[1] < candidate_values[2]

    def test_cvar_reaches_the_exact_constrained_minimum(self):
        rng = np.random.default_rng(26)
        sample = np.column_stack([rng.normal(0.007, 0.03, size=120), 0.012 + 0.025 * rng.standard_t(df=3, size=120)])
        gross, borrow, alpha, cap = 1.5, 0.04, 0.01, 0.9
        weights = _optimize_single(
            np.mean(sample, axis=0) * 12,
            np.cov(sample, rowvar=False) * 12,
            0.04,
            [(0.0, 1.5), (0.0, 1.5)],
            "cvar",
            returns_matrix=sample,
            groups=[AssetGroup(name="Core", tickers=["A"], max_weight=cap)],
            ticker_list=["A", "B"],
            leverage_range=(gross, gross),
            borrow_rate=borrow,
            cvar_alpha=alpha,
        )

        def cvar(w: np.ndarray) -> float:
            return _empirical_cvar(sample @ w - max(np.sum(w) - 1.0, 0.0) * borrow / 12.0, alpha)

        spread = sample[:, 0] - sample[:, 1]
        i, j = np.triu_indices(len(sample), k=1)
        distinct = spread[i] != spread[j]
        crossings = gross * (sample[j, 1] - sample[i, 1])[distinct] / (spread[i] - spread[j])[distinct]
        candidates = np.concatenate([[0.0, cap], crossings[(crossings > 0.0) & (crossings < cap)]])
        exact_minimum = min(cvar(np.array([a, gross - a])) for a in candidates)

        assert weights is not None
        assert np.sum(weights) == pytest.approx(gross, abs=1e-9)
        assert -1e-12 <= weights[0] <= cap + 1e-9
        assert cvar(weights) <= exact_minimum + 1e-12

    def test_cvar_does_not_need_a_feasible_slsqp_seed(self):
        sample = np.random.default_rng(123).normal(0.005, 0.04, (120, 3))
        weights = _optimize_single(
            np.mean(sample, axis=0) * 12,
            np.cov(sample, rowvar=False) * 12,
            0.04,
            [(0.2, 0.2), (0.0, 1.0), (0.0, 1.0)],
            "cvar",
            returns_matrix=sample,
            groups=[AssetGroup(name="Rest", tickers=["B", "C"], min_weight=0.8, max_weight=0.8)],
            ticker_list=["A", "B", "C"],
            leverage_range=(1.0, 1.0),
        )

        assert weights is not None
        assert weights[0] == pytest.approx(0.2, abs=1e-9)
        assert weights[1] + weights[2] == pytest.approx(0.8, abs=1e-9)

    def test_cvar_respects_bounds(self, returns_with_fat_tail):
        sample = returns_with_fat_tail
        mean_annual = np.mean(sample, axis=0) * 12
        cov_annual = np.cov(sample, rowvar=False) * 12
        bounds = [(0.0, 1.0), (0.30, 0.40)]
        w = _optimize_single(
            mean_annual,
            cov_annual,
            rf=0.04,
            bounds=bounds,
            objective="cvar",
            returns_matrix=sample,
            cvar_alpha=0.05,
        )
        assert w is not None
        assert 0.30 - 1e-6 <= w[1] <= 0.40 + 1e-6
        assert abs(np.sum(w) - 1.0) < 1e-6

    def test_cvar_alpha_changes_objective(self, returns_with_fat_tail):
        sample = returns_with_fat_tail
        mean_annual = np.mean(sample, axis=0) * 12
        cov_annual = np.cov(sample, rowvar=False) * 12
        bounds = [(0.0, 1.0)] * 2
        w_5 = _optimize_single(
            mean_annual,
            cov_annual,
            0.04,
            bounds,
            "cvar",
            returns_matrix=sample,
            cvar_alpha=0.05,
        )
        w_25 = _optimize_single(
            mean_annual,
            cov_annual,
            0.04,
            bounds,
            "cvar",
            returns_matrix=sample,
            cvar_alpha=0.25,
        )
        assert w_5 is not None and w_25 is not None
        max_diff = float(np.max(np.abs(w_5 - w_25)))
        assert max_diff > 1e-3, f"α=5% vs α=25% should yield distinguishable weights (max abs diff: {max_diff:.6f})"


class TestLeveragedProjectionBacktestParity:
    def test_ruin_statistic_does_not_disable_later_margin_calls(self):
        history = np.array([[-0.40], [-0.30], [1.00]])
        sampled = np.tile(history, (4, 1))
        common = {
            "borrow_rate": 1e-12,
            "maintenance_margin": 0.25,
            "margin_call_action": "deleverage",
            "intra_month_proxy": False,
        }
        backtest_wealth, _, _, _, backtest_leverage, _ = _simulate_portfolio(
            sampled,
            sampled,
            np.zeros(12),
            np.array([1.5]),
            2.0,
            "none",
            "none",
            0.0,
            False,
            **common,
        )
        projection = _forward_projection(
            returns=sampled,
            cpi_monthly=np.zeros(12),
            weights=np.array([1.5]),
            initial_amount=2.0,
            projection_years=1,
            n_simulations=1,
            block_min=12,
            block_max=12,
            rebalance="none",
            seed=23,
            **common,
        )

        assert projection["ruin_rate"] == 1.0
        assert projection["mc_leverage_stats"]["mean_margin_calls"] == 1.0
        assert backtest_leverage["margin_call_count"] == 1
        np.testing.assert_allclose(
            projection["percentiles"]["p50"][1:],
            np.round(backtest_wealth, 2),
            atol=0.01,
            rtol=0.0,
        )

    @pytest.mark.parametrize("action", ["deleverage", "partial"])
    def test_proxy_off_nonpositive_month_end_breach_matches_backtest(self, action):
        history = np.full((12, 1), -0.60)
        common = {
            "borrow_rate": 1e-12,
            "maintenance_margin": 0.25,
            "margin_call_action": action,
            "intra_month_proxy": False,
        }
        _, _, _, _, backtest_leverage, _ = _simulate_portfolio(
            history,
            history,
            np.zeros(12),
            np.array([2.0]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            **common,
        )
        projection = _forward_projection(
            returns=history,
            cpi_monthly=np.zeros(12),
            weights=np.array([2.0]),
            initial_amount=100_000.0,
            projection_years=1,
            n_simulations=1,
            block_min=12,
            block_max=12,
            rebalance="none",
            seed=23,
            **common,
        )

        assert projection["mc_leverage_stats"]["mean_margin_calls"] == 1.0
        assert projection["mc_leverage_stats"]["mean_total_liquidated"] == pytest.approx(80_000.0, abs=0.01)
        assert backtest_leverage["margin_call_count"] == 1
        assert backtest_leverage["total_liquidated"] == pytest.approx(80_000.0, abs=0.01)

    @pytest.mark.parametrize("action", ["deleverage", "partial"])
    @pytest.mark.parametrize(("intra_month_proxy", "expected_calls"), [(False, 0), (True, 1)])
    def test_interest_exhaustion_wipes_out_without_abs_notional_resurrection(
        self,
        action,
        intra_month_proxy,
        expected_calls,
    ):
        history = np.full((12, 1), -0.999)
        common = {
            "borrow_rate": 0.20,
            "maintenance_margin": 0.25,
            "margin_call_action": action,
            "intra_month_proxy": intra_month_proxy,
        }
        backtest_wealth, _, _, _, backtest_leverage, _ = _simulate_portfolio(
            history,
            history,
            np.zeros(12),
            np.array([2.0]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            **common,
        )
        projection = _forward_projection(
            returns=history,
            cpi_monthly=np.zeros(12),
            weights=np.array([2.0]),
            initial_amount=100_000.0,
            projection_years=1,
            n_simulations=1,
            block_min=12,
            block_max=12,
            rebalance="none",
            seed=23,
            **common,
        )

        assert projection["mc_leverage_stats"]["mean_margin_calls"] == float(expected_calls)
        assert projection["mc_leverage_stats"]["mean_total_liquidated"] == 0.0
        assert backtest_leverage["margin_call_count"] == expected_calls
        assert backtest_leverage["total_liquidated"] == 0.0
        np.testing.assert_allclose(projection["percentiles"]["p50"][1:], backtest_wealth, atol=0.01, rtol=0.0)

    @pytest.mark.parametrize(
        ("action", "expected_equity", "expected_gross", "expected_debt", "expected_leverage", "liquidated"),
        [
            ("deleverage", 140_000.0 / 11.0, 140_000.0 / 11.0, 0.0, 1.0, 100_000.0),
            ("partial", 170_000.0 / 11.0, 280_000.0 / 11.0, 10_000.0, 28.0 / 17.0, 90_000.0),
        ],
    )
    def test_intra_month_liquidation_recovery_matches_hand_oracle_and_backtest(
        self,
        action,
        expected_equity,
        expected_gross,
        expected_debt,
        expected_leverage,
        liquidated,
    ):
        history = np.zeros((12, 1))
        history[0, 0] = -0.30
        common = {
            "borrow_rate": 1e-12,
            "maintenance_margin": 0.25,
            "margin_call_action": action,
            "intra_month_proxy": True,
            "intra_month_multiplier": 1.5,
        }
        backtest_wealth, _, _, _, backtest_leverage, _ = _simulate_portfolio(
            history,
            history,
            np.zeros(12),
            np.array([2.0]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            **common,
        )
        projection = _forward_projection(
            returns=history,
            cpi_monthly=np.zeros(12),
            weights=np.array([2.0]),
            initial_amount=100_000.0,
            projection_years=1,
            n_simulations=1,
            block_min=12,
            block_max=12,
            rebalance="none",
            seed=23,
            **common,
        )

        projected_wealth = projection["percentiles"]["p50"]
        projected_leverage = projection["mc_leverage_stats"]["leverage_history_percentiles"]["p50"]
        projected_gross = projected_wealth[1] * projected_leverage[1]
        projected_debt = projected_gross - projected_wealth[1]
        np.testing.assert_allclose(projected_wealth[1:], np.round(backtest_wealth, 2), atol=0.01, rtol=0.0)
        np.testing.assert_allclose(
            projected_leverage,
            np.round(backtest_leverage["leverage_history"], 4),
            atol=5e-5,
            rtol=0.0,
        )
        assert projected_wealth[1] == pytest.approx(expected_equity, abs=0.01)
        assert projected_gross == pytest.approx(expected_gross, abs=1.0)
        assert projected_debt == pytest.approx(expected_debt, abs=1.0)
        assert projected_leverage[1] == pytest.approx(expected_leverage, abs=5e-5)
        assert projection["mc_leverage_stats"]["mean_total_liquidated"] == liquidated
        assert projection["mc_leverage_stats"]["mean_margin_calls"] == 1.0
        assert backtest_leverage["total_liquidated"] == liquidated
        assert backtest_leverage["margin_call_count"] == 1

    @pytest.mark.parametrize("rebalance", ["none", "annual", "quarterly", "threshold"])
    def test_per_asset_drift_matches_backtest_across_rebalance_modes(self, rebalance):
        seed = 9381
        rng = np.random.default_rng(20260728)
        history = rng.normal([0.012, 0.002], [0.035, 0.022], size=(36, 2))
        sampled_indices = generate_bootstrap_index_matrix(
            1,
            12,
            len(history),
            3,
            8,
            np.random.default_rng(seed),
        )[0]
        returns = history[sampled_indices]
        cpi = np.zeros(12)
        weights = np.array([0.90, 0.60])
        kwargs = {
            "borrow_rate": 0.04,
            "rebalance_spread_pct": 0.002,
            "rebalance_threshold": 0.02,
            "intra_month_proxy": False,
        }

        backtest_wealth, *_ = _simulate_portfolio(
            returns,
            returns,
            cpi,
            weights,
            100_000.0,
            rebalance,
            "none",
            0.0,
            False,
            **kwargs,
        )
        projection = _forward_projection(
            returns=history,
            cpi_monthly=np.zeros(len(history)),
            weights=weights,
            initial_amount=100_000.0,
            projection_years=1,
            n_simulations=1,
            block_min=3,
            block_max=8,
            rebalance=rebalance,
            seed=seed,
            **kwargs,
        )

        np.testing.assert_allclose(
            projection["percentiles"]["p50"][1:],
            np.round(backtest_wealth, 2),
            rtol=0.0,
            atol=0.01,
        )

    def test_rate_stress_scenarios_match_backtest_interest_accounting(self):
        one_month = np.array([[0.025, -0.005]])
        returns = np.repeat(one_month, 12, axis=0)
        cpi = np.zeros(12)
        weights = np.array([0.90, 0.60])
        projection = _forward_projection(
            returns=one_month,
            cpi_monthly=np.zeros(1),
            weights=weights,
            initial_amount=100_000.0,
            projection_years=1,
            n_simulations=1,
            block_min=1,
            block_max=1,
            rebalance="quarterly",
            borrow_rate=0.03,
            rebalance_spread_pct=0.001,
            rate_stress=True,
            seed=11,
        )

        for label, rate in (("base", 0.03), ("+200bps", 0.05), ("+400bps", 0.07)):
            backtest_wealth, *_ = _simulate_portfolio(
                returns,
                returns,
                cpi,
                weights,
                100_000.0,
                "quarterly",
                "none",
                0.0,
                False,
                borrow_rate=rate,
                rebalance_spread_pct=0.001,
            )
            assert projection["rate_stress"][label]["p50_final"] == pytest.approx(
                round(float(backtest_wealth[-1]), 2), abs=0.01
            )


class TestBlackLitterman:
    @pytest.fixture
    def three_asset_cov(self):
        cov = np.array(
            [
                [0.04, 0.01, 0.012],
                [0.01, 0.02, 0.005],
                [0.012, 0.005, 0.03],
            ]
        )
        tickers = ["A", "B", "C"]
        return cov, tickers

    def test_no_views_returns_implied_prior(self, three_asset_cov):
        cov, tickers = three_asset_cov
        mu_bl, sigma_bl = _apply_black_litterman(
            risk_free_rate=0.04,
            cov_annual=cov,
            views=[],
            tickers=tickers,
            delta=2.5,
            tau=0.05,
            w_market=None,
        )
        w_eq = np.ones(3) / 3
        expected_prior = 0.04 + 2.5 * cov @ w_eq
        np.testing.assert_allclose(mu_bl, expected_prior, rtol=1e-9)
        np.testing.assert_allclose(sigma_bl, cov, rtol=1e-9)

    def test_high_confidence_pulls_toward_view(self, three_asset_cov):
        cov, tickers = three_asset_cov
        view_q = 0.20
        view = BLView(assets=[("A", 1.0)], q=view_q, confidence=0.99)
        mu_bl, _ = _apply_black_litterman(
            risk_free_rate=0.0,
            cov_annual=cov,
            views=[view],
            tickers=tickers,
            delta=2.5,
            tau=0.05,
        )
        pi = 2.5 * cov @ (np.ones(3) / 3)
        dist_to_view = abs(mu_bl[0] - view_q)
        dist_to_prior = abs(pi[0] - view_q)
        assert dist_to_view < dist_to_prior * 0.2, (
            f"At c=0.99, posterior on A ({mu_bl[0]:.4f}) should be much closer "
            f"to view Q=0.20 than prior π_A={pi[0]:.4f}. "
            f"dist_to_view={dist_to_view:.4f}, dist_to_prior={dist_to_prior:.4f}"
        )

    def test_low_confidence_stays_near_prior(self, three_asset_cov):
        cov, tickers = three_asset_cov
        view = BLView(assets=[("A", 1.0)], q=0.20, confidence=0.01)
        mu_bl, _ = _apply_black_litterman(
            risk_free_rate=0.0,
            cov_annual=cov,
            views=[view],
            tickers=tickers,
            delta=2.5,
            tau=0.05,
        )
        pi = 2.5 * cov @ (np.ones(3) / 3)
        np.testing.assert_allclose(mu_bl, pi, rtol=0.05)

    def test_relative_view_shifts_assets_oppositely(self, three_asset_cov):
        cov, tickers = three_asset_cov
        view = BLView(
            assets=[("A", 1.0), ("B", -1.0)],
            q=0.05,
            confidence=0.95,
        )
        mu_bl, _ = _apply_black_litterman(
            risk_free_rate=0.0,
            cov_annual=cov,
            views=[view],
            tickers=tickers,
            delta=2.5,
            tau=0.05,
        )
        pi = 2.5 * cov @ (np.ones(3) / 3)
        spread_post = mu_bl[0] - mu_bl[1]
        spread_prior = pi[0] - pi[1]
        assert spread_post > spread_prior, (
            f"Relative view A−B should widen the spread. prior A−B={spread_prior:.4f}, posterior A−B={spread_post:.4f}"
        )
        assert abs(spread_post - 0.05) < abs(spread_prior - 0.05), (
            "Posterior A−B should be closer to view Q=0.05 than prior"
        )

    def test_unknown_ticker_in_view_fails_loudly(self, three_asset_cov):
        cov, tickers = three_asset_cov
        view = BLView(assets=[("XYZ", 1.0)], q=0.10, confidence=0.5)
        with pytest.raises(ValueError, match="unknown ticker"):
            _apply_black_litterman(
                risk_free_rate=0.0,
                cov_annual=cov,
                views=[view],
                tickers=tickers,
                delta=2.5,
                tau=0.05,
            )

    def test_partial_unknown_relative_view_fails_loudly(self, three_asset_cov):
        cov, tickers = three_asset_cov
        view = BLView(assets=[("A", 1.0), ("XYZ", -1.0)], q=0.10, confidence=0.95)
        with pytest.raises(ValueError, match="unknown ticker"):
            _apply_black_litterman(
                risk_free_rate=0.0,
                cov_annual=cov,
                views=[view],
                tickers=tickers,
                return_view_count=True,
            )

    def test_posterior_covariance_grows_with_view(self, three_asset_cov):
        cov, tickers = three_asset_cov
        view = BLView(assets=[("A", 1.0)], q=0.10, confidence=0.5)
        _, sigma_bl = _apply_black_litterman(
            risk_free_rate=0.0,
            cov_annual=cov,
            views=[view],
            tickers=tickers,
            delta=2.5,
            tau=0.05,
        )
        assert np.all(np.diag(sigma_bl) >= np.diag(cov) - 1e-12)
        np.testing.assert_allclose(sigma_bl, sigma_bl.T, rtol=1e-12)

    def test_shape_mismatch_raises(self):
        cov = np.eye(2) * 0.04
        with pytest.raises(ValueError, match="shape"):
            _apply_black_litterman(
                risk_free_rate=0.0,
                cov_annual=cov,
                views=[],
                tickers=["A", "B", "C"],
            )

    def test_w_market_custom(self, three_asset_cov):
        cov, tickers = three_asset_cov
        w = np.array([0.5, 0.5, 0.0])
        mu_bl, _ = _apply_black_litterman(
            risk_free_rate=0.0,
            cov_annual=cov,
            views=[],
            tickers=tickers,
            delta=2.5,
            tau=0.05,
            w_market=w,
        )
        expected = 2.5 * cov @ w
        np.testing.assert_allclose(mu_bl, expected, rtol=1e-9)

    def test_clamp_extreme_confidence(self, three_asset_cov):
        cov, tickers = three_asset_cov
        view = BLView(assets=[("A", 1.0)], q=0.10, confidence=0.0)
        mu_bl, sigma_bl = _apply_black_litterman(
            risk_free_rate=0.0,
            cov_annual=cov,
            views=[view],
            tickers=tickers,
        )
        pi = 2.5 * cov @ (np.ones(3) / 3)
        np.testing.assert_allclose(mu_bl, pi, rtol=0.05)
        eigvals = np.linalg.eigvalsh(sigma_bl)
        assert np.all(eigvals > -1e-9)

    def test_rank_deficient_cov_fails_loudly(self):
        rng = np.random.default_rng(0)
        a = rng.normal(size=2)
        b = rng.normal(size=2)
        rows = [a, b, a + b, 2 * a, 0.5 * a - 0.5 * b]
        loadings = np.asarray(rows)
        cov = loadings @ loadings.T
        tickers = ["A", "B", "C", "D", "E"]
        view = BLView(assets=[("A", 1.0)], q=0.20, confidence=0.9)
        with pytest.raises(ValueError, match="ill-conditioned"):
            _apply_black_litterman(
                risk_free_rate=0.0,
                cov_annual=cov,
                views=[view],
                tickers=tickers,
            )
