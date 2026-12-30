import numpy as np
import pandas as pd
import pytest
from scipy.cluster.hierarchy import fcluster

from server.features.strategy.clustering import (
    ClusterConfig,
    UniverseClusterer,
    _run_bootstrap_hierarchy_analysis,
    _silhouette_samples,
)


def synthetic_returns(n=8):
    rng = np.random.default_rng(195)
    factors = rng.normal(0.005, 0.025, (72, 3))
    return pd.DataFrame(
        {f"ETF{i}": factors[:, i % 3] + rng.normal(0, 0.008, 72) for i in range(n)},
        index=pd.date_range("2000-01-31", periods=72, freq="ME"),
    )


@pytest.mark.parametrize("method", ["ward", "average", "complete", "single"])
def test_cuts_preserve_tree_and_describe_members_not_portfolio(method):
    returns = synthetic_returns()
    tickers = list(returns.columns)
    result = UniverseClusterer("unused")._build_result(
        ClusterConfig(n_clusters=3, linkage_method=method, stability_bootstrap=0),
        tickers,
        [],
        returns,
        {},
        {},
        0,
    )
    Z = np.asarray(result["linkage_matrix"])
    corr = returns.corr().to_numpy()
    distance = np.sqrt(np.clip((1 - corr) / 2, 0, 1))
    assert set(result["cluster_cuts"]) == {str(k) for k in range(1, len(tickers))}
    for key, cut in result["cluster_cuts"].items():
        labels = fcluster(Z, int(key), criterion="maxclust")
        assert cut["cluster_labels"] == dict(zip(tickers, labels, strict=True))
        assert cut["n_clusters"] == len(set(labels))
        assert cut["n_clusters"] <= int(key)
        for cluster in cut["clusters"]:
            members = cluster["tickers"]
            indices = [tickers.index(ticker) for ticker in members]
            pairs = [(i, j) for i in indices for j in indices if i < j]
            pair_mean = np.mean([corr[i, j] for i, j in pairs]) if pairs else 0
            assert cluster["avg_intra_corr"] == round(float(pair_mean), 4)
            assert cluster["avg_return"] == round(float(returns[members].mean().mean() * 12), 4)
            assert cluster["avg_volatility"] == round(float(returns[members].std(ddof=1).mean() * np.sqrt(12)), 4)
            medoid = min(indices, key=lambda i: np.mean([distance[i, j] for j in indices]))
            assert cluster["representative"] == tickers[medoid]
            assert cluster["correlation_representative"] == tickers[medoid]
    selected = result["cluster_cuts"]["3"]
    for key in ("clusters", "cluster_labels", "silhouette_score", "silhouette_per_ticker"):
        assert selected[key] == result[key]
    assert "stability" not in selected


def test_each_cut_stability_matches_a_standalone_run_of_the_same_histories():
    returns = synthetic_returns(5)
    tickers = list(returns.columns)
    result = UniverseClusterer("unused")._build_result(
        ClusterConfig(n_clusters=2, stability_bootstrap=7, block_min=3, block_max=6, random_seed=42),
        tickers,
        [],
        returns,
        {},
        {},
        0,
    )
    for key, cut in result["cluster_cuts"].items():
        standalone = _run_bootstrap_hierarchy_analysis(
            returns_df=returns,
            original_Z=np.asarray(result["linkage_matrix"]),
            target_counts={int(key)},
            linkage_method="ward",
            n_bootstrap=7,
            block_min=3,
            block_max=6,
            random_seed=43,
        )["stability_by_target"][int(key)]
        assert cut["stability"] == standalone
        for cluster in cut["clusters"]:
            indices = [tickers.index(t) for t in cluster["tickers"]]
            pairs = [(i, j) for i in indices for j in indices if i < j]
            mean = np.mean([standalone["co_association_matrix"][i][j] for i, j in pairs]) if pairs else 0
            assert cluster["stability"] == round(float(mean), 4)


def test_cut_range_includes_twenty_and_larger_configured_counts():
    returns = synthetic_returns(32)
    for requested, expected in [(2, 20), (25, 25)]:
        result = UniverseClusterer("unused")._build_result(
            ClusterConfig(n_clusters=requested, max_clusters=15, stability_bootstrap=0),
            list(returns.columns),
            [],
            returns,
            {},
            {},
            0,
        )
        assert list(result["cluster_cuts"]) == [str(k) for k in range(1, expected + 1)]


def test_tied_heights_never_fabricate_requested_number_of_groups():
    returns = synthetic_returns(3)
    returns["COPY"] = returns["ETF0"]
    result = UniverseClusterer("unused")._build_result(
        ClusterConfig(n_clusters=3, stability_bootstrap=0),
        list(returns.columns),
        [],
        returns,
        {},
        {},
        0,
    )
    for cut in result["cluster_cuts"].values():
        assert cut["cluster_labels"]["ETF0"] == cut["cluster_labels"]["COPY"]


def test_vectorized_silhouettes_match_definition_including_singletons():
    rng = np.random.default_rng(22)
    points = rng.normal(size=(31, 4))
    distance = np.linalg.norm(points[:, None] - points[None, :], axis=2)
    labels = np.array([i % 5 if i < 30 else 9 for i in range(31)])
    expected = []
    for i, own in enumerate(labels):
        peers = [j for j in range(len(labels)) if labels[j] == own and j != i]
        if not peers:
            expected.append(0)
            continue
        a = np.mean([distance[i, j] for j in peers])
        b = min(np.mean(distance[i, labels == other]) for other in set(labels) if other != own)
        expected.append((b - a) / max(a, b))
    np.testing.assert_allclose(_silhouette_samples(distance, labels), expected, atol=1e-14)
