import numpy as np
import pandas as pd
import pytest
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.spatial.distance import pdist, squareform
from scipy.stats import binom

from server.features.strategy.clustering import (
    ClusterConfig,
    ClusterInputError,
    UniverseClusterer,
    _adjusted_rand_index,
    _bootstrap_elbow_candidate,
    _correlation_features,
    _correlation_geometry,
    _dispersion_elbow_candidate,
    _elbow_search_diagnostic,
    _exact_binomial_lower_bound,
    _hierarchy_log_wk,
    _hierarchy_selection_diagnostic,
    _run_bootstrap_hierarchy_analysis,
    _silhouette_samples,
    _summarize_elbow_bootstrap,
    _within_cluster_dispersion,
)
from server.platform.market_data.downloads import _write_ticker_manifest


class TestWithinClusterDispersion:
    def test_single_cluster_formula(self):
        dist_sq = np.array(
            [
                [0.0, 1.0, 4.0],
                [1.0, 0.0, 1.0],
                [4.0, 1.0, 0.0],
            ]
        )
        labels = np.array([1, 1, 1])
        w = _within_cluster_dispersion(dist_sq, labels)
        expected = (0 + 1 + 4 + 1 + 0 + 1 + 4 + 1 + 0) / (2.0 * 3)
        assert abs(w - expected) < 1e-10

    def test_two_clusters_reduces_dispersion(self):
        dist_sq = np.array(
            [
                [0.0, 0.01, 9.0, 9.0],
                [0.01, 0.0, 9.0, 9.0],
                [9.0, 9.0, 0.0, 0.01],
                [9.0, 9.0, 0.01, 0.0],
            ]
        )
        labels_1 = np.array([1, 1, 1, 1])
        labels_2 = np.array([1, 1, 2, 2])
        w1 = _within_cluster_dispersion(dist_sq, labels_1)
        w2 = _within_cluster_dispersion(dist_sq, labels_2)
        assert w2 < w1

    def test_singleton_clusters_zero(self):
        dist_sq = np.array(
            [
                [0.0, 1.0, 4.0],
                [1.0, 0.0, 1.0],
                [4.0, 1.0, 0.0],
            ]
        )
        labels = np.array([1, 2, 3])
        w = _within_cluster_dispersion(dist_sq, labels)
        assert w == 0.0


class TestHierarchySelection:
    def test_dispersion_elbow_returns_the_endpoint_normalized_candidate(self):
        result = _dispersion_elbow_candidate([10.0, 8.8, 7.8, 7.0, 6.4, 5.3, 4.9, 4.7, 4.6, 4.5])

        assert result is not None
        assert result[0] == 6
        assert result[1] > 0

    def test_dispersion_elbow_rejects_linear_or_malformed_curves(self):
        assert _dispersion_elbow_candidate([10.0, 9.0, 8.0, 7.0]) is None
        assert _dispersion_elbow_candidate([10.0, float("nan"), 8.0]) is None

    def test_ward_log_dispersion_curve_matches_direct_pairwise_definition(self):
        rng = np.random.default_rng(91)
        points = rng.normal(size=(14, 9))
        dist = squareform(pdist(points))
        Z = linkage(squareform(dist, checks=False), method="ward")

        actual = _hierarchy_log_wk(dist, Z, max_k=8, linkage_method="ward")
        expected = []
        for k in range(1, 9):
            labels = fcluster(Z, k, criterion="maxclust")
            expected.append(np.log(_within_cluster_dispersion(dist**2, labels)))

        np.testing.assert_allclose(actual, expected, rtol=0, atol=1e-12)

    def test_elbow_search_audit_requires_stable_nested_caps(self):
        observed = [10.0, 7.2, 5.5, 4.8, 4.5, 4.3, 4.15, 4.05, 3.98, 3.92]

        diagnostic = _elbow_search_diagnostic(observed)

        assert diagnostic["candidate_k"] == 4
        assert diagnostic["cap_stable"] is True
        assert diagnostic["eligible_for_bootstrap"] is True
        assert len(diagnostic["cap_audit"]) >= 2
        assert all(entry["location_agrees"] for entry in diagnostic["cap_audit"])

    def test_elbow_search_audit_rejects_a_curve_without_an_elbow(self):
        observed = [10.0, 9.0, 8.0, 7.0, 6.0, 5.0]

        diagnostic = _elbow_search_diagnostic(observed)

        assert diagnostic["candidate_k"] is None
        assert diagnostic["eligible_for_bootstrap"] is False

    def test_elbow_search_audit_rejects_a_bound_sensitive_candidate(self):
        observed = [
            28.3335,
            27.3949,
            25.5407,
            25.1569,
            25.1210,
            24.0864,
            22.6571,
            20.6776,
            19.3983,
            19.2052,
            18.0836,
            17.3051,
            16.9272,
            15.2871,
            13.8556,
            12.2367,
            11.0123,
            9.6140,
            8.2376,
            7.7225,
        ]

        diagnostic = _elbow_search_diagnostic(observed)

        assert diagnostic["candidate_k"] == 3
        assert [entry["candidate_k"] for entry in diagnostic["cap_audit"]] == [9, 3, 3]
        assert diagnostic["cap_stable"] is False
        assert diagnostic["eligible_for_bootstrap"] is False

    def test_elbow_search_audit_degrades_cleanly_when_only_two_cuts_exist(self):
        diagnostic = _elbow_search_diagnostic([2.0, 1.0])

        assert diagnostic == {
            "candidate_k": None,
            "strength": 0.0,
            "cap_audit": [],
            "cap_stable": False,
            "eligible_for_bootstrap": False,
        }

    def test_bootstrap_elbow_requires_conservative_majority_support(self):
        diagnostic = {
            "candidate_k": 6,
            "eligible_for_bootstrap": True,
            "cap_stable": True,
        }
        candidates = [5, 6, 7] * 30 + [None] * 10

        result = _summarize_elbow_bootstrap(diagnostic, candidates)

        assert result["status"] == "selected"
        assert result["selected_k"] == 6
        assert result["support_count"] == 90
        assert result["support_rate"] == pytest.approx(0.9)
        assert result["support_confidence_lower"] > 0.5
        assert result["candidate_counts"] == {"5": 30, "6": 30, "7": 30, "none": 10}

    def test_bootstrap_resamples_the_declared_full_range_elbow(self):
        history_curve = [
            28.3335,
            27.3949,
            25.5407,
            25.1569,
            25.1210,
            24.0864,
            22.6571,
            20.6776,
            19.3983,
            19.2052,
            18.0836,
            17.3051,
            16.9272,
            15.2871,
            13.8556,
            12.2367,
            11.0123,
            9.6140,
            8.2376,
            7.7225,
        ]

        assert _bootstrap_elbow_candidate(history_curve, {"eligible_for_bootstrap": True}) == 3

    def test_exact_lower_bound_inverts_the_one_sided_binomial_tail(self):
        lower = _exact_binomial_lower_bound(90, 100, confidence=0.95)

        assert binom.sf(89, 100, lower) == pytest.approx(0.05, abs=1e-12)

    def test_bootstrap_elbow_fails_closed_for_diffuse_locations(self):
        diagnostic = {
            "candidate_k": 6,
            "eligible_for_bootstrap": True,
            "cap_stable": True,
        }
        candidates = [2] * 50 + [10] * 50

        result = _summarize_elbow_bootstrap(diagnostic, candidates)

        assert result["status"] == "bootstrap_unstable"
        assert result["selected_k"] is None
        assert result["support_count"] == 0
        assert result["support_confidence_lower"] == 0

    def test_bootstrap_monte_carlo_error_converges_with_more_runs(self):
        diagnostic = {
            "candidate_k": 6,
            "eligible_for_bootstrap": True,
            "cap_stable": True,
        }
        small = _summarize_elbow_bootstrap(diagnostic, [6] * 80 + [None] * 20)
        large = _summarize_elbow_bootstrap(diagnostic, [6] * 800 + [None] * 200)

        assert large["monte_carlo_standard_error"] < small["monte_carlo_standard_error"]

    def test_hierarchy_bootstrap_is_deterministic_and_reuses_one_ensemble(self, clustered_returns):
        _, _, dist = _correlation_geometry(clustered_returns)
        Z = linkage(squareform(dist, checks=False), method="ward")
        hierarchy = _hierarchy_selection_diagnostic(
            dist,
            Z,
            max_k=10,
            linkage_method="ward",
        )
        candidate = hierarchy["elbow_diagnostic"]["candidate_k"]
        kwargs = {
            "returns_df": clustered_returns,
            "original_Z": Z,
            "target_counts": {candidate},
            "linkage_method": "ward",
            "n_bootstrap": 51,
            "block_min": 6,
            "block_max": 24,
            "random_seed": 43,
            "max_k": 10,
            "elbow_search_diagnostic": hierarchy["elbow_diagnostic"],
            "progress_phase": "hierarchy_bootstrap",
        }

        first = _run_bootstrap_hierarchy_analysis(**kwargs)
        second = _run_bootstrap_hierarchy_analysis(**kwargs)

        assert first == second
        assert set(first["stability_by_target"]) == {candidate}
        assert first["elbow_validation"]["bootstrap_samples"] == 51
        assert sum(first["elbow_validation"]["candidate_counts"].values()) == 51


class TestCorrelationDistance:
    def test_zero_variance_assets_fail_loud_with_ticker_name(self):
        returns = pd.DataFrame(
            {
                "TREND": [0.01, 0.02, 0.03, 0.01, 0.02],
                "CONST": [0.0, 0.0, 0.0, 0.0, 0.0],
                "ALT": [0.02, -0.01, 0.01, 0.02, -0.01],
            }
        )

        with pytest.raises(ValueError, match="zero-variance return series: CONST"):
            _correlation_features(returns)

    def test_correlation_geometry_matches_pandas_for_variable_assets(self):
        rng = np.random.default_rng(42)
        returns = pd.DataFrame(rng.normal(size=(30, 4)), columns=list("ABCD"))

        _, corr, dist = _correlation_geometry(returns)

        np.testing.assert_allclose(corr, returns.corr().values, atol=1e-12)
        np.testing.assert_allclose(dist**2, 0.5 * (1.0 - corr), atol=1e-12)

    def test_exact_duplicate_feature_rows_have_exact_zero_distance(self):
        rng = np.random.default_rng(0)
        first = rng.normal(size=3)
        second = rng.normal(size=3)
        returns = pd.DataFrame({"AAA": first, "BBB": first, "CCC": second, "DDD": second})

        features, corr, dist = _correlation_geometry(returns)

        assert np.array_equal(features[0], features[1])
        assert np.array_equal(features[2], features[3])
        assert corr[0, 1] == 1.0
        assert corr[2, 3] == 1.0
        assert dist[0, 1] == 0.0
        assert dist[2, 3] == 0.0


class TestSilhouette:
    def test_perfect_clusters_high_score(self):
        dist = np.array(
            [
                [0, 0.1, 0.1, 5.0, 5.0, 5.0],
                [0.1, 0, 0.1, 5.0, 5.0, 5.0],
                [0.1, 0.1, 0, 5.0, 5.0, 5.0],
                [5.0, 5.0, 5.0, 0, 0.1, 0.1],
                [5.0, 5.0, 5.0, 0.1, 0, 0.1],
                [5.0, 5.0, 5.0, 0.1, 0.1, 0],
            ],
            dtype=float,
        )
        labels = np.array([1, 1, 1, 2, 2, 2])
        scores = _silhouette_samples(dist, labels)
        assert np.mean(scores) > 0.8

    def test_random_labels_near_zero(self):
        rng = np.random.default_rng(42)
        n = 20
        dist = rng.uniform(0.5, 1.5, (n, n))
        dist = (dist + dist.T) / 2
        np.fill_diagonal(dist, 0)
        labels = rng.choice([1, 2, 3], size=n)
        scores = _silhouette_samples(dist, labels)
        assert abs(np.mean(scores)) < 0.5

    def test_single_cluster_zero(self):
        dist = np.array(
            [
                [0, 1, 2],
                [1, 0, 1],
                [2, 1, 0],
            ],
            dtype=float,
        )
        labels = np.array([1, 1, 1])
        scores = _silhouette_samples(dist, labels)
        np.testing.assert_array_equal(scores, np.zeros(3))

    def test_singleton_cluster_score_is_zero(self):
        dist = np.array(
            [
                [0.0, 0.1, 4.0],
                [0.1, 0.0, 4.0],
                [4.0, 4.0, 0.0],
            ]
        )
        labels = np.array([1, 1, 2])

        scores = _silhouette_samples(dist, labels)

        assert scores[2] == 0.0

    def test_scores_in_range(self):
        rng = np.random.default_rng(42)
        n = 15
        dist = rng.uniform(0, 2, (n, n))
        dist = (dist + dist.T) / 2
        np.fill_diagonal(dist, 0)
        labels = rng.choice([1, 2, 3], size=n)
        scores = _silhouette_samples(dist, labels)
        assert np.all(scores >= -1.0 - 1e-10)
        assert np.all(scores <= 1.0 + 1e-10)


class TestAdjustedRandIndex:
    def test_random_labels_near_zero(self):
        rng = np.random.default_rng(42)
        n = 100
        a = rng.choice(5, size=n)
        b = rng.choice(5, size=n)
        ari = _adjusted_rand_index(a, b)
        assert abs(ari) < 0.3

    def test_permutation_invariant(self):
        a = np.array([1, 1, 2, 2, 3, 3])
        b = np.array([3, 3, 1, 1, 2, 2])
        assert abs(_adjusted_rand_index(a, b) - 1.0) < 1e-10

    def test_n_less_than_2(self):
        a = np.array([1])
        b = np.array([2])
        assert _adjusted_rand_index(a, b) == 1.0

    def test_all_same_label(self):
        a = np.array([1, 1, 1, 1])
        b = np.array([2, 2, 2, 2])
        assert abs(_adjusted_rand_index(a, b) - 1.0) < 1e-10


class TestFilterHistory:
    def test_drops_short_history_tickers(self, tmp_path, clustered_returns):
        import os

        from server.features.strategy.clustering import UniverseClusterer

        data_dir = str(tmp_path)
        rng = np.random.default_rng(42)
        dates_long = pd.date_range("2000-01-31", periods=300, freq="ME")
        dates_short = pd.date_range("2020-01-31", periods=24, freq="ME")

        for _i, tkr in enumerate(["AAA", "BBB", "CCC"]):
            close = 100 * np.cumprod(1 + rng.normal(0.005, 0.03, 300))
            ticker_path = os.path.join(data_dir, f"{tkr}.csv")
            pd.DataFrame({"Date": dates_long, "Close": close, "Adj Close": close, "Dividends": 0.0}).to_csv(
                ticker_path, index=False
            )
            _write_ticker_manifest(ticker_path, tkr, "yfinance", "1990-01-01", "USD")

        close = 100 * np.cumprod(1 + rng.normal(0.005, 0.03, 24))
        short_path = os.path.join(data_dir, "SHORT.csv")
        pd.DataFrame({"Date": dates_short, "Close": close, "Adj Close": close, "Dividends": 0.0}).to_csv(
            short_path, index=False
        )
        _write_ticker_manifest(short_path, "SHORT", "yfinance", "1990-01-01", "USD")

        cpi = 100 * np.cumprod(1 + rng.normal(0.002, 0.001, 300))
        pd.DataFrame({"Date": dates_long, "CPI": cpi}).to_csv(os.path.join(data_dir, "inflation.csv"), index=False)

        clusterer = UniverseClusterer(data_dir)
        available, failed, returns_df = clusterer._filter_history(
            ["AAA", "BBB", "CCC", "SHORT"],
            [],
            min_history_years=10,
        )
        assert "SHORT" in failed
        assert len(available) >= 3
        result = clusterer._build_result(
            ClusterConfig(n_clusters=2, stability_bootstrap=0),
            available,
            failed,
            returns_df,
            {ticker: "Test" for ticker in available},
            {ticker: ticker for ticker in available},
            elapsed=0.0,
            skip_stability=True,
        )
        assert result["tickers_dropped"] == ["SHORT"]
        assert result["tickers_download_failed"] == []
        assert result["tickers_history_dropped"] == ["SHORT"]

    def test_drops_tied_short_history_boundary_as_one_set(self, tmp_path):
        rng = np.random.default_rng(43)
        long_dates = pd.date_range("2000-01-31", periods=241, freq="ME")
        short_dates = pd.date_range("2015-11-30", periods=129, freq="ME")
        for ticker in ("AAA", "BBB", "CCC"):
            levels = 100 * np.cumprod(1 + rng.normal(0.005, 0.02, len(long_dates)))
            path = tmp_path / f"{ticker}.csv"
            pd.DataFrame({"Date": long_dates, "Close": levels, "Adj Close": levels, "Dividends": 0.0}).to_csv(
                path, index=False
            )
            _write_ticker_manifest(str(path), ticker, "yfinance", "1990-01-01", "USD")
        for ticker in ("SHORT1", "SHORT2"):
            levels = 100 * np.cumprod(1 + rng.normal(0.005, 0.02, len(short_dates)))
            path = tmp_path / f"{ticker}.csv"
            pd.DataFrame({"Date": short_dates, "Close": levels, "Adj Close": levels, "Dividends": 0.0}).to_csv(
                path, index=False
            )
            _write_ticker_manifest(str(path), ticker, "yfinance", "1990-01-01", "USD")

        available, failed, returns = UniverseClusterer(str(tmp_path))._filter_history(
            ["AAA", "BBB", "CCC", "SHORT1", "SHORT2"],
            [],
            min_history_years=20,
        )

        assert available == ["AAA", "BBB", "CCC"]
        assert failed == ["SHORT1", "SHORT2"]
        assert len(returns) == 240

    def test_nominal_explore_history_is_not_truncated_by_unused_cpi(self, tmp_path):
        dates = pd.date_range("2000-01-31", periods=241, freq="ME")
        for offset, ticker in enumerate(["AAA", "BBB", "CCC"]):
            close = 100 * np.cumprod(1 + 0.004 + 0.001 * np.sin(np.arange(len(dates)) + offset))
            path = tmp_path / f"{ticker}.csv"
            pd.DataFrame({"Date": dates, "Close": close, "Adj Close": close, "Dividends": 0.0}).to_csv(
                path, index=False
            )
            _write_ticker_manifest(str(path), ticker, "yfinance", "1990-01-01", "USD")
        pd.DataFrame(
            {"Date": pd.date_range("2000-01-31", periods=12, freq="ME"), "CPI": np.linspace(100, 102, 12)}
        ).to_csv(tmp_path / "inflation.csv", index=False)

        available, failed, returns = UniverseClusterer(str(tmp_path))._filter_history(
            ["AAA", "BBB", "CCC"], [], min_history_years=20, denomination="USD"
        )

        assert available == ["AAA", "BBB", "CCC"]
        assert failed == []
        assert len(returns) == 240

    def test_forwards_denomination_to_canonical_loader(self, tmp_path, monkeypatch):
        dates = pd.date_range("2000-01-31", periods=150, freq="ME")
        inflation_dir = tmp_path / "cache" / "inflation"
        inflation_dir.mkdir(parents=True)
        pd.DataFrame({"Date": dates, "USD_PER_EUR": 1.2}).to_csv(
            inflation_dir / "eurusd_month_end_history.csv", index=False
        )
        for ticker in ["AAA", "BBB", "CCC"]:
            prices = np.linspace(100.0, 150.0, len(dates))
            path = tmp_path / f"{ticker}.csv"
            pd.DataFrame({"Date": dates, "Close": prices, "Adj Close": prices, "Dividends": 0.0}).to_csv(
                path, index=False
            )
            _write_ticker_manifest(str(path), ticker, "yfinance", "1990-01-01", "USD")

        calls = []
        returns = pd.DataFrame(
            np.random.default_rng(42).normal(size=(120, 3)),
            index=pd.date_range("2001-01-31", periods=120, freq="ME"),
            columns=["AAA", "BBB", "CCC"],
        )

        def fake_load_data(data_dir, tickers, data_source, denomination):
            calls.append((data_dir, tickers, data_source, denomination))
            return returns

        monkeypatch.setattr("server.features.strategy.clustering.load_nominal_returns", fake_load_data)

        available, _, actual = UniverseClusterer(str(tmp_path))._filter_history(
            ["AAA", "BBB", "CCC"],
            [],
            min_history_years=10,
            denomination="EUR",
        )

        assert available == ["AAA", "BBB", "CCC"]
        assert actual is returns
        assert calls == [(str(tmp_path), available, "yfinance", "EUR")]

    def test_corrupt_successful_artifact_is_not_reclassified_as_unavailable(self, tmp_path):
        dates = pd.date_range("2000-01-31", periods=130, freq="ME")
        for ticker in ["AAA", "BBB", "CCC"]:
            path = tmp_path / f"{ticker}.csv"
            columns = {"Date": dates, "Adj Close": np.linspace(100.0, 150.0, len(dates)), "Dividends": 0.0}
            if ticker != "BBB":
                columns["Close"] = columns["Adj Close"]
            pd.DataFrame(columns).to_csv(path, index=False)
            _write_ticker_manifest(str(path), ticker, "yfinance", "1990-01-01", "USD")

        with pytest.raises(ValueError, match="BBB.*official 'Close' column"):
            UniverseClusterer(str(tmp_path))._filter_history(
                ["AAA", "BBB", "CCC"],
                [],
                min_history_years=10,
            )

    def test_streaming_stability_rejects_terminal_length_blocks(self, tmp_path, monkeypatch):
        import server.features.strategy.clustering as clustering_mod

        tickers = ["AAA", "BBB", "CCC"]
        returns = pd.DataFrame(
            np.random.default_rng(42).normal(size=(12, 3)),
            index=pd.date_range("2024-01-31", periods=12, freq="ME"),
            columns=tickers,
        )
        clusterer = UniverseClusterer(str(tmp_path))
        monkeypatch.setattr(
            clusterer,
            "_resolve_tickers",
            lambda _categories: (
                tickers,
                {ticker: "Test" for ticker in tickers},
                {ticker: ticker for ticker in tickers},
            ),
        )
        monkeypatch.setattr(clusterer, "_validate_downloaded_price_currency", lambda *_args: None)
        monkeypatch.setattr(clusterer, "_filter_history", lambda *_args: (tickers, [], returns))
        monkeypatch.setattr(
            clustering_mod, "download_ticker", lambda ticker, *_args, **_kwargs: str(tmp_path / f"{ticker}.csv")
        )
        config = ClusterConfig(
            categories=["Test"],
            n_clusters=2,
            stability_bootstrap=5,
            block_min=6,
            block_max=12,
        )

        with pytest.raises(ClusterInputError, match="must be shorter than the observed history"):
            list(clusterer.run_streaming(config))

    def test_singleton_cluster_statistics_are_neutral_and_returns_are_arithmetic_annualized(self):
        months = np.arange(36)
        returns = pd.DataFrame(
            {
                "AAA": 0.01 + 0.002 * np.sin(months),
                "BBB": 0.01 + 0.002 * np.sin(months),
                "CCC": -0.005 - 0.003 * np.sin(months),
            },
            index=pd.date_range("2022-01-31", periods=36, freq="ME"),
        )
        metadata = {ticker: "Test" for ticker in returns.columns}
        result = UniverseClusterer("unused")._build_result(
            ClusterConfig(
                categories=["Test"],
                n_clusters=2,
                stability_bootstrap=5,
                block_min=3,
                block_max=6,
            ),
            list(returns.columns),
            [],
            returns,
            metadata,
            metadata,
            elapsed=0.0,
        )
        singleton = next(cluster for cluster in result["clusters"] if cluster["tickers"] == ["CCC"])

        assert singleton["avg_intra_corr"] == 0.0
        assert singleton["stability"] == 0.0
        assert singleton["avg_return"] == round(float(returns["CCC"].mean() * 12), 4)

    @pytest.mark.parametrize("streaming", [False, True], ids=["run", "run-streaming"])
    def test_every_run_delegates_cache_reuse_to_canonical_downloader(self, tmp_path, monkeypatch, streaming):
        import server.features.strategy.clustering as clustering_mod

        tickers = ["AAA", "BBB", "CCC"]
        calls = []
        clusterer = UniverseClusterer(str(tmp_path), data_source="sharadar", provider=object())
        monkeypatch.setattr(
            clusterer,
            "_resolve_tickers",
            lambda _categories: (
                tickers,
                {ticker: "Test" for ticker in tickers},
                {ticker: ticker for ticker in tickers},
            ),
        )

        def download(ticker, *_args, **_kwargs):
            calls.append(ticker)
            ticker_path = tmp_path / "cache" / "sharadar" / f"{ticker}.csv"
            ticker_path.parent.mkdir(parents=True, exist_ok=True)
            pd.DataFrame(
                {
                    "Date": pd.date_range("2020-01-31", periods=2, freq="ME"),
                    "Adj Close": [100.0, 101.0],
                }
            ).to_csv(ticker_path, index=False)
            _write_ticker_manifest(str(ticker_path), ticker, "sharadar", "1990-01-01", "USD")
            return str(ticker_path)

        monkeypatch.setattr(clustering_mod, "download_ticker", download)

        config = ClusterConfig(categories=["Test"], n_clusters=2, stability_bootstrap=0)
        if streaming:
            stream = clusterer.run_streaming(config)
            for message in stream:
                if message.get("phase") == "download_done":
                    break
            stream.close()
        else:
            monkeypatch.setattr(clustering_mod, "_ticker_csv_path", lambda *_args: __file__)
            returns = pd.DataFrame(
                np.random.default_rng(42).normal(size=(24, 3)),
                index=pd.date_range("2020-01-31", periods=24, freq="ME"),
                columns=tickers,
            )
            monkeypatch.setattr(clusterer, "_filter_history", lambda *_args: (tickers, [], returns))
            monkeypatch.setattr(clusterer, "_build_result", lambda *_args: {})
            clusterer.run(config)

        assert sorted(calls) == tickers

    def test_streaming_records_exact_download_outcome_without_exposing_it(self, tmp_path, monkeypatch):
        import server.features.strategy.clustering as clustering_mod

        tickers = ["AAA", "BBB", "CCC", "DDD"]
        clusterer = UniverseClusterer(str(tmp_path), data_source="sharadar", provider=object())
        monkeypatch.setattr(
            clusterer,
            "_resolve_tickers",
            lambda _categories: (
                tickers,
                {ticker: "Test" for ticker in tickers},
                {ticker: ticker for ticker in tickers},
            ),
        )

        def download(ticker, *_args, **_kwargs):
            if ticker == "DDD":
                raise ValueError("synthetic unavailable ticker")
            ticker_path = tmp_path / "cache" / "sharadar" / f"{ticker}.csv"
            ticker_path.parent.mkdir(parents=True, exist_ok=True)
            pd.DataFrame(
                {
                    "Date": pd.date_range("2020-01-31", periods=2, freq="ME"),
                    "Adj Close": [100.0, 101.0],
                }
            ).to_csv(ticker_path, index=False)
            _write_ticker_manifest(str(ticker_path), ticker, "sharadar", "1990-01-01", "USD")
            return str(ticker_path)

        monkeypatch.setattr(clustering_mod, "download_ticker", download)
        stream = clusterer.run_streaming(ClusterConfig(categories=["Test"], n_clusters=2, stability_bootstrap=0))

        filtering = next(message for message in stream if message.get("phase") == "filtering")
        stream.close()

        assert clusterer._stream_download_outcome == (
            tuple(tickers),
            frozenset({"AAA", "BBB", "CCC"}),
            frozenset({"DDD"}),
        )
        assert "_stream_download_outcome" not in filtering

    def test_sharadar_downloads_overlap_and_keep_request_order(self, tmp_path, monkeypatch):
        import threading

        import server.features.strategy.clustering as clustering_mod

        tickers = ["AAA", "BBB", "CCC", "DDD"]
        clusterer = UniverseClusterer(str(tmp_path), data_source="sharadar", provider=object())
        monkeypatch.setattr(
            clusterer,
            "_resolve_tickers",
            lambda _categories: (
                tickers,
                {ticker: "Test" for ticker in tickers},
                {ticker: ticker for ticker in tickers},
            ),
        )
        all_started = threading.Barrier(len(tickers), timeout=5)

        def download(ticker, *_args, **_kwargs):
            all_started.wait()
            ticker_path = tmp_path / "cache" / "sharadar" / f"{ticker}.csv"
            ticker_path.parent.mkdir(parents=True, exist_ok=True)
            pd.DataFrame(
                {
                    "Date": pd.date_range("2020-01-31", periods=2, freq="ME"),
                    "Adj Close": [100.0, 101.0],
                }
            ).to_csv(ticker_path, index=False)
            _write_ticker_manifest(str(ticker_path), ticker, "sharadar", "1990-01-01", "USD")
            return str(ticker_path)

        monkeypatch.setattr(clustering_mod, "download_ticker", download)
        stream = clusterer.run_streaming(ClusterConfig(categories=["Test"], n_clusters=2, stability_bootstrap=0))

        progress = []
        for message in stream:
            if message.get("phase") == "download":
                progress.append(message["ticker"])
            if message.get("phase") == "filtering":
                break
        stream.close()

        assert progress == tickers
        assert clusterer._stream_download_outcome == (tuple(tickers), frozenset(tickers), frozenset())

    def test_closing_the_stream_cancels_queued_downloads_without_waiting(self, tmp_path, monkeypatch):
        import threading

        import server.features.strategy.clustering as clustering_mod

        workers = clustering_mod.SHARADAR_DOWNLOAD_WORKERS
        tickers = [f"T{index:02d}" for index in range(workers + 4)]
        clusterer = UniverseClusterer(str(tmp_path), data_source="sharadar", provider=object())
        monkeypatch.setattr(
            clusterer,
            "_resolve_tickers",
            lambda _categories: (
                tickers,
                {ticker: "Test" for ticker in tickers},
                {ticker: ticker for ticker in tickers},
            ),
        )
        release = threading.Event()
        started = []

        def download(ticker, *_args, **_kwargs):
            started.append(ticker)
            release.wait(timeout=10)
            raise ValueError("synthetic unavailable ticker")

        monkeypatch.setattr(clustering_mod, "download_ticker", download)
        stream = clusterer.run_streaming(ClusterConfig(categories=["Test"], n_clusters=2, stability_bootstrap=0))
        assert next(stream)["phase"] == "download"

        closer = threading.Thread(target=stream.close)
        closer.start()
        closer.join(timeout=2)
        still_waiting = closer.is_alive()
        release.set()
        closer.join(timeout=10)

        assert not still_waiting
        assert len(started) <= workers

    @pytest.mark.parametrize("streaming", [False, True], ids=["run", "run-streaming"])
    def test_eur_runs_fail_when_any_selected_download_is_unavailable(self, tmp_path, monkeypatch, streaming):
        import server.features.strategy.clustering as clustering_mod

        tickers = ["AAA", "BBB", "CCC"]
        clusterer = UniverseClusterer(str(tmp_path))
        monkeypatch.setattr(
            clusterer,
            "_resolve_tickers",
            lambda _categories: (
                tickers,
                {ticker: "Test" for ticker in tickers},
                {ticker: ticker for ticker in tickers},
            ),
        )

        def unavailable(ticker, *_args, **_kwargs):
            raise ValueError(f"{ticker} unavailable")

        monkeypatch.setattr(clustering_mod, "download_ticker", unavailable)
        config = ClusterConfig(
            categories=["Test"],
            denomination="EUR",
            n_clusters=2,
            stability_bootstrap=0,
        )

        with pytest.raises(ValueError, match="every selected ticker.*AAA failed"):
            if streaming:
                list(clusterer.run_streaming(config))
            else:
                clusterer.run(config)

    def test_result_echoes_denomination(self, clustered_returns):
        available = list(clustered_returns.columns)
        metadata = {ticker: "Synthetic" for ticker in available}
        result = UniverseClusterer("unused")._build_result(
            ClusterConfig(n_clusters=3, stability_bootstrap=0, denomination="EUR"),
            available,
            [],
            clustered_returns,
            metadata,
            metadata,
            elapsed=0.0,
        )

        assert result["denomination"] == "EUR"

    def test_auto_without_bootstrap_is_explicitly_inconclusive(self, clustered_returns):
        available = list(clustered_returns.columns)
        metadata = {ticker: "Synthetic" for ticker in available}
        result = UniverseClusterer("unused")._build_result(
            ClusterConfig(n_clusters=0, max_clusters=10, stability_bootstrap=0),
            available,
            [],
            clustered_returns,
            metadata,
            metadata,
            elapsed=0.0,
        )

        selection = result["cluster_count_selection"]
        assert selection["mode"] == "hierarchy_bootstrap"
        assert selection["selection_status"] == "inconclusive"
        assert selection["selection_method"] == "hierarchy_elbow"
        assert selection["elbow_validation"]["status"] == "bootstrap_unavailable"
        assert result["hierarchy_diagnostic"]["elbow_diagnostic"]["candidate_k"] == selection["target"]
        assert result["gap_statistics"] is None

    def test_bootstrap_validated_elbow_selects_the_cluster_count(self, clustered_returns):
        available = list(clustered_returns.columns)
        metadata = {ticker: "Synthetic" for ticker in available}
        result = UniverseClusterer("unused")._build_result(
            ClusterConfig(
                n_clusters=0,
                max_clusters=10,
                stability_bootstrap=100,
                block_min=6,
                block_max=24,
            ),
            available,
            [],
            clustered_returns,
            metadata,
            metadata,
            elapsed=0.0,
        )

        selection = result["cluster_count_selection"]
        assert selection["target"] == 3
        assert selection["selection_status"] == "elbow_selected"
        assert selection["selection_method"] == "bootstrap_validated_elbow"
        assert selection["elbow_validation"]["status"] == "selected"
        assert selection["elbow_validation"]["bootstrap_samples"] == 100
        assert selection["elbow_validation"]["support_count"] == 100
        assert selection["elbow_validation"]["support_confidence_lower"] > 0.5
        assert result["stability"]["n_bootstrap"] == 100
        assert result["gap_statistics"] is None

    def test_result_reports_actual_labels_and_surfaces_requested_count_clamp(self):
        rng = np.random.default_rng(0)
        first = rng.normal(size=3)
        second = rng.normal(size=3)
        returns = pd.DataFrame(
            {"AAA": first, "BBB": first, "CCC": second, "DDD": second},
            index=pd.date_range("2020-01-31", periods=3, freq="ME"),
        )
        tickers = list(returns.columns)
        metadata = {ticker: "Synthetic" for ticker in tickers}

        result = UniverseClusterer("unused")._build_result(
            ClusterConfig(n_clusters=30, stability_bootstrap=0),
            tickers,
            [],
            returns,
            metadata,
            metadata,
            elapsed=0.0,
        )

        distinct_labels = len(set(result["cluster_labels"].values()))
        assert result["cluster_labels"]["AAA"] == result["cluster_labels"]["BBB"]
        assert result["cluster_labels"]["CCC"] == result["cluster_labels"]["DDD"]
        assert distinct_labels == 2
        assert result["n_clusters"] == distinct_labels
        assert result["cluster_count_selection"]["actual"] == distinct_labels
        assert result["cluster_count_selection"] == {
            "mode": "fixed",
            "requested": 30,
            "target": 3,
            "actual": distinct_labels,
            "clamped": True,
        }
