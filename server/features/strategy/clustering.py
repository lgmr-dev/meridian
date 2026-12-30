from __future__ import annotations

import os
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from server.features.retirement.engine import (
    _require_usd_price_currencies,
    generate_bootstrap_index_matrix,
    load_nominal_returns,
)
from server.platform.market_data.downloads import (
    _effective_ticker_data_source,
    _load_monthly_price_levels,
    _read_ticker_manifest,
    _ticker_csv_path,
    download_ticker,
)
from server.platform.market_data.fx_history import fx_monthly_returns


class ClusterInputError(ValueError):
    pass


SHARADAR_DOWNLOAD_WORKERS = 8
ELBOW_BOOTSTRAP_CONFIDENCE = 0.95
ELBOW_BOOTSTRAP_REQUIRED_SUPPORT = 0.5
ELBOW_BOOTSTRAP_K_TOLERANCE = 1
ELBOW_CAP_FRACTIONS = (0.5, 0.75, 1.0)


def _sanitize_correlation(corr: np.ndarray | pd.DataFrame, n: int) -> np.ndarray:
    arr = np.asarray(corr, dtype=float)
    if n == 1 and arr.ndim == 0:
        arr = np.ones((1, 1), dtype=float)
    if arr.shape != (n, n):
        raise ValueError(f"Correlation matrix must have shape {(n, n)}, got {arr.shape}")
    if not np.isfinite(arr).all():
        raise ValueError("Correlation matrix contains undefined or non-finite values")
    arr = (arr + arr.T) / 2.0
    arr = np.clip(arr, -1.0, 1.0)
    np.fill_diagonal(arr, 1.0)
    return arr


def _correlation_distance(corr: np.ndarray | pd.DataFrame, n: int) -> tuple[np.ndarray, np.ndarray]:
    corr_clean = _sanitize_correlation(corr, n)
    dist = np.sqrt(0.5 * (1.0 - corr_clean))
    np.fill_diagonal(dist, 0.0)
    return corr_clean, dist


def _correlation_features(returns_df: pd.DataFrame) -> np.ndarray:
    values = returns_df.to_numpy(dtype=float).T
    if values.shape[1] < 2:
        raise ValueError("At least two monthly return observations are required for correlation")
    if not np.isfinite(values).all():
        raise ValueError("Return history contains non-finite values")

    means = values.mean(axis=1, keepdims=True)
    stds = values.std(axis=1, ddof=1)
    invalid = ~np.isfinite(stds) | (stds <= np.finfo(float).eps)
    if invalid.any():
        names = [str(returns_df.columns[i]) for i in np.flatnonzero(invalid)]
        raise ValueError("Correlation is undefined for zero-variance return series: " + ", ".join(names))
    return (values - means) / stds[:, None]


def _correlation_geometry(returns_df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    features = _correlation_features(returns_df)
    observations = features.shape[1]
    corr = features @ features.T / (observations - 1)
    _, duplicate_groups = np.unique(features, axis=0, return_inverse=True)
    exact_duplicate_mask = duplicate_groups[:, None] == duplicate_groups[None, :]
    corr[exact_duplicate_mask] = 1.0
    corr_clean, dist = _correlation_distance(corr, len(returns_df.columns))
    return features, corr_clean, dist


ETF_UNIVERSE: dict[str, list[dict[str, str]]] = {
    "US Large Cap": [
        {"ticker": "SPY", "name": "SPDR S&P 500"},
        {"ticker": "IVV", "name": "iShares Core S&P 500"},
        {"ticker": "VOO", "name": "Vanguard S&P 500"},
        {"ticker": "VTI", "name": "Vanguard Total Stock Market"},
        {"ticker": "QQQ", "name": "Invesco Nasdaq 100"},
        {"ticker": "VUG", "name": "Vanguard Growth"},
        {"ticker": "VTV", "name": "Vanguard Value"},
        {"ticker": "MGK", "name": "Vanguard Mega Cap Growth"},
        {"ticker": "SCHG", "name": "Schwab U.S. Large-Cap Growth"},
        {"ticker": "SCHD", "name": "Schwab U.S. Dividend Equity"},
        {"ticker": "RSP", "name": "Invesco S&P 500 Equal Weight"},
        {"ticker": "IWB", "name": "iShares Russell 1000"},
        {"ticker": "IWF", "name": "iShares Russell 1000 Growth"},
        {"ticker": "IWD", "name": "iShares Russell 1000 Value"},
    ],
    "US Mid Cap": [
        {"ticker": "IJH", "name": "iShares S&P MidCap 400"},
        {"ticker": "VO", "name": "Vanguard Mid-Cap"},
        {"ticker": "MDY", "name": "SPDR S&P MidCap 400"},
        {"ticker": "IWR", "name": "iShares Russell Mid-Cap"},
        {"ticker": "VOT", "name": "Vanguard Mid-Cap Growth"},
        {"ticker": "VOE", "name": "Vanguard Mid-Cap Value"},
    ],
    "US Small Cap": [
        {"ticker": "IWM", "name": "iShares Russell 2000"},
        {"ticker": "IJR", "name": "iShares S&P SmallCap 600"},
        {"ticker": "VB", "name": "Vanguard Small-Cap"},
        {"ticker": "IWN", "name": "iShares Russell 2000 Value"},
        {"ticker": "IWO", "name": "iShares Russell 2000 Growth"},
        {"ticker": "SCHA", "name": "Schwab U.S. Small-Cap"},
        {"ticker": "VBR", "name": "Vanguard Small-Cap Value"},
        {"ticker": "VBK", "name": "Vanguard Small-Cap Growth"},
    ],
    "Intl Developed": [
        {"ticker": "EFA", "name": "iShares MSCI EAFE"},
        {"ticker": "VEA", "name": "Vanguard FTSE Developed Markets"},
        {"ticker": "IEFA", "name": "iShares Core MSCI EAFE"},
        {"ticker": "VGK", "name": "Vanguard FTSE Europe"},
        {"ticker": "EWJ", "name": "iShares MSCI Japan"},
        {"ticker": "IEUR", "name": "iShares Core MSCI Europe"},
        {"ticker": "EWG", "name": "iShares MSCI Germany"},
        {"ticker": "EWU", "name": "iShares MSCI United Kingdom"},
        {"ticker": "EWA", "name": "iShares MSCI Australia"},
        {"ticker": "EWC", "name": "iShares MSCI Canada"},
        {"ticker": "SCHF", "name": "Schwab Intl Equity"},
    ],
    "Emerging Markets": [
        {"ticker": "EEM", "name": "iShares MSCI Emerging Markets"},
        {"ticker": "VWO", "name": "Vanguard FTSE Emerging Markets"},
        {"ticker": "IEMG", "name": "iShares Core MSCI EM"},
        {"ticker": "FXI", "name": "iShares China Large-Cap"},
        {"ticker": "EWZ", "name": "iShares MSCI Brazil"},
        {"ticker": "INDA", "name": "iShares MSCI India"},
        {"ticker": "EWT", "name": "iShares MSCI Taiwan"},
        {"ticker": "EWY", "name": "iShares MSCI South Korea"},
        {"ticker": "THD", "name": "iShares MSCI Thailand"},
        {"ticker": "MCHI", "name": "iShares MSCI China"},
    ],
    "US Sectors": [
        {"ticker": "XLF", "name": "Financial Select Sector"},
        {"ticker": "XLK", "name": "Technology Select Sector"},
        {"ticker": "XLE", "name": "Energy Select Sector"},
        {"ticker": "XLV", "name": "Health Care Select Sector"},
        {"ticker": "XLI", "name": "Industrials Select Sector"},
        {"ticker": "XLP", "name": "Consumer Staples Select"},
        {"ticker": "XLY", "name": "Consumer Discretionary Select"},
        {"ticker": "XLU", "name": "Utilities Select Sector"},
        {"ticker": "XLRE", "name": "Real Estate Select Sector"},
        {"ticker": "XLC", "name": "Communication Services Select"},
        {"ticker": "XLB", "name": "Materials Select Sector"},
    ],
    "US Govt Bonds": [
        {"ticker": "SHY", "name": "iShares 1-3 Year Treasury"},
        {"ticker": "IEF", "name": "iShares 7-10 Year Treasury"},
        {"ticker": "TLT", "name": "iShares 20+ Year Treasury"},
        {"ticker": "TIP", "name": "iShares TIPS Bond"},
        {"ticker": "GOVT", "name": "iShares U.S. Treasury Bond"},
        {"ticker": "STIP", "name": "iShares 0-5 Year TIPS"},
        {"ticker": "SHV", "name": "iShares Short Treasury Bond"},
        {"ticker": "VGSH", "name": "Vanguard Short-Term Treasury"},
        {"ticker": "VGIT", "name": "Vanguard Intermediate Treasury"},
        {"ticker": "VGLT", "name": "Vanguard Long-Term Treasury"},
    ],
    "US Corp/Agg Bonds": [
        {"ticker": "AGG", "name": "iShares Core U.S. Aggregate"},
        {"ticker": "BND", "name": "Vanguard Total Bond Market"},
        {"ticker": "LQD", "name": "iShares IG Corporate Bond"},
        {"ticker": "HYG", "name": "iShares High Yield Corporate"},
        {"ticker": "VCIT", "name": "Vanguard Intermediate Corp Bond"},
        {"ticker": "VCSH", "name": "Vanguard Short-Term Corp Bond"},
        {"ticker": "JNK", "name": "SPDR Bloomberg High Yield"},
        {"ticker": "IGSB", "name": "iShares 1-5 Year IG Corp"},
    ],
    "Intl Bonds": [
        {"ticker": "BNDX", "name": "Vanguard Total Intl Bond"},
        {"ticker": "EMB", "name": "iShares JP Morgan EM Bond"},
        {"ticker": "IAGG", "name": "iShares Intl Aggregate Bond"},
        {"ticker": "PCY", "name": "Invesco Emerging Markets Sovereign Debt"},
        {"ticker": "BWX", "name": "SPDR Bloomberg Intl Treasury"},
    ],
    "Commodities": [
        {"ticker": "GLD", "name": "SPDR Gold Shares"},
        {"ticker": "IAU", "name": "iShares Gold Trust"},
        {"ticker": "SLV", "name": "iShares Silver Trust"},
        {"ticker": "DBC", "name": "Invesco DB Commodity Index"},
        {"ticker": "GSG", "name": "iShares S&P GSCI Commodity"},
        {"ticker": "PDBC", "name": "Invesco Optimum Yield Diversified Commodity"},
        {"ticker": "USO", "name": "United States Oil Fund"},
        {"ticker": "UNG", "name": "United States Natural Gas Fund"},
        {"ticker": "CPER", "name": "United States Copper Fund"},
    ],
    "REITs": [
        {"ticker": "VNQ", "name": "Vanguard Real Estate"},
        {"ticker": "IYR", "name": "iShares U.S. Real Estate"},
        {"ticker": "VNQI", "name": "Vanguard Global ex-US Real Estate"},
        {"ticker": "REM", "name": "iShares Mortgage Real Estate"},
        {"ticker": "SCHH", "name": "Schwab U.S. REIT"},
        {"ticker": "ICF", "name": "iShares Cohen & Steers REIT"},
    ],
    "Global / Multi-Asset": [
        {"ticker": "ACWI", "name": "iShares MSCI ACWI"},
        {"ticker": "VT", "name": "Vanguard Total World Stock"},
        {"ticker": "URTH", "name": "iShares MSCI World"},
        {"ticker": "AOR", "name": "iShares Core Growth Allocation"},
        {"ticker": "AOA", "name": "iShares Core Aggressive Allocation"},
    ],
    "Alternatives": [
        {"ticker": "BTAL", "name": "AGF U.S. Market Neutral Anti-Beta"},
        {"ticker": "MNA", "name": "IQ Merger Arbitrage"},
        {"ticker": "CTA", "name": "Simplify Managed Futures"},
        {"ticker": "DBMF", "name": "iMGP DBi Managed Futures"},
        {"ticker": "KMLM", "name": "KFA Mount Lucas Managed Futures"},
    ],
    "Dividend / Income": [
        {"ticker": "VYM", "name": "Vanguard High Dividend Yield"},
        {"ticker": "DVY", "name": "iShares Select Dividend"},
        {"ticker": "HDV", "name": "iShares Core High Dividend"},
        {"ticker": "SPYD", "name": "SPDR Portfolio S&P 500 High Div"},
        {"ticker": "NOBL", "name": "ProShares S&P 500 Dividend Aristocrats"},
        {"ticker": "DGRO", "name": "iShares Core Dividend Growth"},
    ],
    "Factor / Smart Beta": [
        {"ticker": "MTUM", "name": "iShares MSCI USA Momentum"},
        {"ticker": "USMV", "name": "iShares MSCI USA Min Volatility"},
        {"ticker": "QUAL", "name": "iShares MSCI USA Quality"},
        {"ticker": "VLUE", "name": "iShares MSCI USA Enhanced Value"},
        {"ticker": "SIZE", "name": "iShares MSCI USA Size Factor"},
        {"ticker": "SPLV", "name": "Invesco S&P 500 Low Volatility"},
    ],
}


@dataclass
class ClusterConfig:
    categories: list[str] = field(default_factory=list)
    min_history_years: int = 10
    linkage_method: str = "ward"
    n_clusters: int = 0
    max_clusters: int = 15
    stability_bootstrap: int = 2000
    block_min: int = 6
    block_max: int = 24
    denomination: str = "USD"
    random_seed: int = 42


def _within_cluster_dispersion(dist_sq: np.ndarray, labels: np.ndarray) -> float:
    total = 0.0
    for k in np.unique(labels):
        mask = labels == k
        n_k = mask.sum()
        if n_k <= 1:
            continue
        sub = dist_sq[np.ix_(mask, mask)]
        total += sub.sum() / (2.0 * n_k)
    return total


def _dispersion_elbow_candidate(log_wk: list[float]) -> tuple[int, float] | None:
    """Knee principle: Satopaa et al. (2011), DOI 10.1109/ICDCSW.2011.20."""
    values = np.asarray(log_wk, dtype=float)
    if len(values) < 3 or not np.isfinite(values).all():
        return None
    total_drop = float(values[0] - values[-1])
    if total_drop <= np.finfo(float).eps:
        return None
    x = np.linspace(0.0, 1.0, len(values))
    normalized_drop = (values[0] - values) / total_drop
    deviations = normalized_drop - x
    interior_idx = int(np.argmax(deviations[1:-1])) + 1
    strength = float(deviations[interior_idx])
    if strength <= np.finfo(float).eps:
        return None
    return interior_idx + 1, strength


def _hierarchy_log_wk(
    dist_matrix: np.ndarray,
    Z: np.ndarray,
    max_k: int,
    linkage_method: str,
) -> list[float]:
    from scipy.cluster.hierarchy import fcluster

    dist = np.asarray(dist_matrix, dtype=float)
    linkage_matrix = np.asarray(Z, dtype=float)
    n = dist.shape[0]
    bounded_max_k = min(int(max_k), n - 1)
    if dist.shape != (n, n) or bounded_max_k < 1:
        raise ValueError("Hierarchy dispersion requires a square distance matrix and at least two points")

    if linkage_method == "ward" and np.all(np.diff(linkage_matrix[:, 2]) > 0):
        cumulative_merge_cost = np.cumsum(0.5 * np.square(linkage_matrix[:, 2]))
        dispersions = [float(cumulative_merge_cost[n - k - 1]) for k in range(1, bounded_max_k + 1)]
    else:
        dist_sq = np.square(dist)
        dispersions = []
        for k in range(1, bounded_max_k + 1):
            labels = fcluster(linkage_matrix, k, criterion="maxclust")
            dispersions.append(_within_cluster_dispersion(dist_sq, labels))

    return [float(np.log(max(value, 1e-10))) for value in dispersions]


def _elbow_cap_values(max_k: int, candidate_k: int) -> list[int]:
    caps = {max(3, int(np.ceil(max_k * fraction))) for fraction in ELBOW_CAP_FRACTIONS}
    return sorted(cap for cap in caps if cap <= max_k and cap >= candidate_k + 2)


def _elbow_search_diagnostic(log_wk: list[float]) -> dict:
    values = np.asarray(log_wk, dtype=float)
    if values.ndim != 1 or not np.isfinite(values).all():
        raise ValueError("Observed dispersion curve must be one-dimensional and finite")
    if len(values) < 3:
        return {
            "candidate_k": None,
            "strength": 0.0,
            "cap_audit": [],
            "cap_stable": False,
            "eligible_for_bootstrap": False,
        }

    candidate = _dispersion_elbow_candidate(values.tolist())
    candidate_k = candidate[0] if candidate is not None else None
    strength = candidate[1] if candidate is not None else 0.0
    cap_audit = []
    if candidate_k is not None:
        for cap in _elbow_cap_values(len(values), candidate_k):
            cap_candidate = _dispersion_elbow_candidate(values[:cap].tolist())
            cap_k = cap_candidate[0] if cap_candidate is not None else None
            cap_audit.append(
                {
                    "max_k": cap,
                    "candidate_k": cap_k,
                    "strength": cap_candidate[1] if cap_candidate is not None else 0.0,
                    "location_agrees": bool(
                        cap_k is not None and abs(cap_k - candidate_k) <= ELBOW_BOOTSTRAP_K_TOLERANCE
                    ),
                }
            )

    cap_stable = bool(len(cap_audit) >= 2 and all(entry["location_agrees"] for entry in cap_audit))
    return {
        "candidate_k": candidate_k,
        "strength": float(strength),
        "cap_audit": cap_audit,
        "cap_stable": cap_stable,
        "eligible_for_bootstrap": bool(candidate is not None and cap_stable),
    }


def _hierarchy_selection_diagnostic(
    dist_matrix: np.ndarray,
    Z: np.ndarray,
    max_k: int,
    linkage_method: str,
) -> dict:
    log_wk = _hierarchy_log_wk(dist_matrix, Z, max_k, linkage_method)
    return {
        "k_values": list(range(1, len(log_wk) + 1)),
        "log_wk": log_wk,
        "elbow_diagnostic": _elbow_search_diagnostic(log_wk),
    }


def _exact_binomial_lower_bound(successes: int, total: int, confidence: float) -> float:
    """Clopper and Pearson (1934), Biometrika 26(4), 404-413, https://doi.org/10.1093/biomet/26.4.404."""
    if total < 1 or successes < 0 or successes > total:
        raise ValueError("Binomial support counts must satisfy 0 <= successes <= total")
    if not 0 < confidence < 1:
        raise ValueError("Binomial confidence must lie strictly between zero and one")
    if successes == 0:
        return 0.0
    from scipy.stats import beta

    return float(beta.ppf(1.0 - confidence, successes, total - successes + 1))


def _summarize_elbow_bootstrap(search_diagnostic: dict, candidates: list[int | None]) -> dict:
    observed_k = search_diagnostic.get("candidate_k")
    total = len(candidates)
    numeric_candidates = [int(value) for value in candidates if isinstance(value, (int, np.integer))]
    counts = {str(value): numeric_candidates.count(value) for value in sorted(set(numeric_candidates))}
    none_count = total - len(numeric_candidates)
    if none_count:
        counts["none"] = none_count

    support_count = (
        sum(abs(value - observed_k) <= ELBOW_BOOTSTRAP_K_TOLERANCE for value in numeric_candidates)
        if isinstance(observed_k, int)
        else 0
    )
    support_rate = support_count / total if total else 0.0
    support_lower = _exact_binomial_lower_bound(support_count, total, ELBOW_BOOTSTRAP_CONFIDENCE) if total else 0.0
    monte_carlo_se = float(np.sqrt(support_rate * (1.0 - support_rate) / total)) if total else 0.0

    if observed_k is None:
        status = "no_observed_elbow"
    elif not search_diagnostic.get("cap_stable", False):
        status = "cap_unstable"
    elif total == 0:
        status = "bootstrap_unavailable"
    elif support_lower <= ELBOW_BOOTSTRAP_REQUIRED_SUPPORT:
        status = "bootstrap_unstable"
    else:
        status = "selected"

    return {
        "status": status,
        "selected_k": int(observed_k) if status == "selected" else None,
        "bootstrap_samples": total,
        "support_count": int(support_count),
        "support_rate": float(support_rate),
        "support_confidence": ELBOW_BOOTSTRAP_CONFIDENCE,
        "support_confidence_lower": float(support_lower),
        "required_support_probability": ELBOW_BOOTSTRAP_REQUIRED_SUPPORT,
        "location_tolerance": ELBOW_BOOTSTRAP_K_TOLERANCE,
        "monte_carlo_standard_error": monte_carlo_se,
        "candidate_counts": counts,
    }


def _silhouette_samples(dist_matrix: np.ndarray, labels: np.ndarray) -> np.ndarray:
    """Rousseeuw (1987), p. 56: a singleton silhouette is zero."""
    n = len(labels)
    unique_labels, inverse = np.unique(labels, return_inverse=True)
    if len(unique_labels) <= 1:
        return np.zeros(n)

    membership = inverse[:, None] == np.arange(len(unique_labels))[None, :]
    counts = membership.sum(axis=0)
    sums = dist_matrix @ membership.astype(float)
    own_counts = counts[inverse]
    a = sums[np.arange(n), inverse] / np.maximum(own_counts - 1, 1)
    means = sums / counts
    means[np.arange(n), inverse] = np.inf
    b = means.min(axis=1)
    denom = np.maximum(a, b)
    scores = np.divide(b - a, denom, out=np.zeros(n), where=denom > 0)
    scores[own_counts == 1] = 0.0
    return scores


def _adjusted_rand_index(labels_a: np.ndarray, labels_b: np.ndarray) -> float:
    n = len(labels_a)
    if n < 2:
        return 1.0

    classes_a = np.unique(labels_a)
    classes_b = np.unique(labels_b)
    a_map = {v: i for i, v in enumerate(classes_a)}
    b_map = {v: i for i, v in enumerate(classes_b)}
    nij = np.zeros((len(classes_a), len(classes_b)), dtype=np.int64)
    for k in range(n):
        nij[a_map[labels_a[k]], b_map[labels_b[k]]] += 1

    a_sums = nij.sum(axis=1)
    b_sums = nij.sum(axis=0)

    def c2(x: np.ndarray) -> np.ndarray:
        return x * (x - 1) // 2

    sum_comb_nij = c2(nij).sum()
    sum_comb_a = c2(a_sums).sum()
    sum_comb_b = c2(b_sums).sum()
    comb_n = n * (n - 1) // 2

    expected = sum_comb_a * sum_comb_b / comb_n if comb_n > 0 else 0
    max_index = (sum_comb_a + sum_comb_b) / 2
    denom = max_index - expected
    if denom == 0:
        return 1.0
    return float((sum_comb_nij - expected) / denom)


def _stability_analysis(
    returns_df: pd.DataFrame,
    original_labels: np.ndarray,
    n_clusters: int,
    linkage_method: str,
    n_bootstrap: int = 200,
    block_min: int = 6,
    block_max: int = 24,
    random_seed: int = 42,
    on_progress: callable | None = None,
) -> dict:
    from scipy.cluster.hierarchy import fcluster, linkage
    from scipy.spatial.distance import squareform

    returns = returns_df.values
    H, n = returns.shape
    if block_max >= H:
        raise ClusterInputError(
            f"stability block_max ({block_max}) must be shorter than the observed history ({H} months)"
        )
    rng = np.random.default_rng(random_seed)

    idx_matrix = generate_bootstrap_index_matrix(n_bootstrap, H, H, block_min, block_max, rng)

    co_assoc = np.zeros((n, n))
    ari_scores = []
    sil_scores = []

    for b in range(n_bootstrap):
        boot_returns = pd.DataFrame(returns[idx_matrix[b]], columns=returns_df.columns)
        _, _, boot_dist = _correlation_geometry(boot_returns)

        boot_condensed = squareform(boot_dist, checks=False)
        boot_Z = linkage(boot_condensed, method=linkage_method)
        boot_labels = fcluster(boot_Z, n_clusters, criterion="maxclust")

        ari = _adjusted_rand_index(original_labels, boot_labels)
        ari_scores.append(ari)

        sil = float(np.mean(_silhouette_samples(boot_dist, boot_labels)))
        sil_scores.append(sil)

        for k in np.unique(boot_labels):
            members = np.where(boot_labels == k)[0]
            if len(members) > 1:
                idx_i, idx_j = np.triu_indices(len(members), k=1)
                mi = members[idx_i]
                mj = members[idx_j]
                co_assoc[mi, mj] += 1
                co_assoc[mj, mi] += 1

        if on_progress and (b + 1) % 50 == 0:
            on_progress(b + 1, n_bootstrap)

    if on_progress:
        on_progress(n_bootstrap, n_bootstrap)

    co_assoc /= n_bootstrap
    np.fill_diagonal(co_assoc, 1.0)

    return {
        "co_association_matrix": co_assoc.tolist(),
        "ari_scores": ari_scores,
        "ari_mean": round(float(np.mean(ari_scores)), 4),
        "ari_p10": round(float(np.percentile(ari_scores, 10)), 4),
        "ari_p90": round(float(np.percentile(ari_scores, 90)), 4),
        "silhouette_distribution": {
            "mean": round(float(np.mean(sil_scores)), 4),
            "std": round(float(np.std(sil_scores)), 4),
            "p10": round(float(np.percentile(sil_scores, 10)), 4),
            "p90": round(float(np.percentile(sil_scores, 90)), 4),
        },
        "n_bootstrap": n_bootstrap,
    }


def _bootstrap_elbow_candidate(log_wk: list[float], search_diagnostic: dict) -> int | None:
    if not search_diagnostic.get("eligible_for_bootstrap", False):
        return None
    candidate = _dispersion_elbow_candidate(log_wk)
    return candidate[0] if candidate is not None else None


def _finalize_stability_accumulator(accumulator: dict, n_bootstrap: int) -> dict:
    co_assoc = accumulator["co_association"] / n_bootstrap
    np.fill_diagonal(co_assoc, 1.0)
    ari_scores = accumulator["ari_scores"]
    sil_scores = accumulator["silhouette_scores"]
    return {
        "co_association_matrix": co_assoc.tolist(),
        "ari_scores": ari_scores,
        "ari_mean": round(float(np.mean(ari_scores)), 4),
        "ari_p10": round(float(np.percentile(ari_scores, 10)), 4),
        "ari_p90": round(float(np.percentile(ari_scores, 90)), 4),
        "silhouette_distribution": {
            "mean": round(float(np.mean(sil_scores)), 4),
            "std": round(float(np.std(sil_scores)), 4),
            "p10": round(float(np.percentile(sil_scores, 10)), 4),
            "p90": round(float(np.percentile(sil_scores, 90)), 4),
        },
        "n_bootstrap": n_bootstrap,
    }


def _bootstrap_hierarchy_analysis_streaming(
    returns_df: pd.DataFrame,
    original_Z: np.ndarray,
    target_counts: set[int],
    linkage_method: str,
    n_bootstrap: int,
    block_min: int,
    block_max: int,
    random_seed: int,
    max_k: int | None = None,
    elbow_search_diagnostic: dict | None = None,
    progress_phase: str = "stability",
):
    """Politis and Romano (1992), "A Circular Block-Resampling Procedure for Stationary Data"."""
    from scipy.cluster.hierarchy import fcluster, linkage
    from scipy.spatial.distance import squareform

    if n_bootstrap < 1:
        raise ValueError("Hierarchy bootstrap analysis requires at least one sample")
    returns = returns_df.to_numpy(dtype=float)
    history_len, n_tickers = returns.shape
    if block_max >= history_len:
        raise ClusterInputError(
            f"stability block_max ({block_max}) must be shorter than the observed history ({history_len} months)"
        )
    bounded_targets = {min(max(1, int(target)), n_tickers - 1) for target in target_counts}
    if not bounded_targets:
        raise ValueError("Hierarchy bootstrap analysis requires at least one target count")

    original_labels = {target: fcluster(original_Z, target, criterion="maxclust") for target in bounded_targets}
    accumulators = {
        target: {
            "co_association": np.zeros((n_tickers, n_tickers), dtype=float),
            "ari_scores": [],
            "silhouette_scores": [],
        }
        for target in bounded_targets
    }
    elbow_candidates: list[int | None] = []
    audit_elbow = bool(
        elbow_search_diagnostic
        and elbow_search_diagnostic.get("eligible_for_bootstrap", False)
        and max_k is not None
        and max_k >= 3
    )

    rng = np.random.default_rng(random_seed)
    idx_matrix = generate_bootstrap_index_matrix(
        n_bootstrap,
        history_len,
        history_len,
        block_min,
        block_max,
        rng,
    )

    for b in range(n_bootstrap):
        boot_returns = pd.DataFrame(returns[idx_matrix[b]], columns=returns_df.columns)
        _, _, boot_dist = _correlation_geometry(boot_returns)
        boot_Z = linkage(squareform(boot_dist, checks=False), method=linkage_method)

        if audit_elbow:
            boot_log_wk = _hierarchy_log_wk(boot_dist, boot_Z, int(max_k), linkage_method)
            elbow_candidates.append(_bootstrap_elbow_candidate(boot_log_wk, elbow_search_diagnostic or {}))

        for target, accumulator in accumulators.items():
            boot_labels = fcluster(boot_Z, target, criterion="maxclust")
            accumulator["ari_scores"].append(_adjusted_rand_index(original_labels[target], boot_labels))
            accumulator["silhouette_scores"].append(float(np.mean(_silhouette_samples(boot_dist, boot_labels))))
            accumulator["co_association"] += boot_labels[:, None] == boot_labels[None, :]

        if (b + 1) % 50 == 0 or b + 1 == n_bootstrap:
            yield {
                "type": "progress",
                "phase": progress_phase,
                "current": b + 1,
                "total": n_bootstrap,
            }

    analysis = {
        "stability_by_target": {
            target: _finalize_stability_accumulator(accumulator, n_bootstrap)
            for target, accumulator in accumulators.items()
        },
        "elbow_validation": (
            _summarize_elbow_bootstrap(elbow_search_diagnostic or {}, elbow_candidates)
            if elbow_search_diagnostic is not None
            else None
        ),
    }
    yield {"type": "bootstrap_result", "analysis": analysis}


def _run_bootstrap_hierarchy_analysis(**kwargs) -> dict:
    analysis = None
    for message in _bootstrap_hierarchy_analysis_streaming(**kwargs):
        if message["type"] == "bootstrap_result":
            analysis = message["analysis"]
    if analysis is None:
        raise RuntimeError("Hierarchy bootstrap analysis did not produce a result")
    return analysis


def _bootstrap_target_counts(config: ClusterConfig, n_tickers: int, hierarchy_diagnostic: dict | None) -> set[int]:
    if config.n_clusters == 0 and hierarchy_diagnostic is None:
        raise ValueError("Automatic cluster-count bootstrap requires hierarchy diagnostics")
    return set(range(1, min(max(20, config.max_clusters, config.n_clusters), n_tickers - 1) + 1))


def _summarize_hierarchy_cut(
    target: int,
    Z: np.ndarray,
    available: list[str],
    corr: np.ndarray,
    dist: np.ndarray,
    ann_returns: pd.Series,
    ann_vol: pd.Series,
    ticker_to_cat: dict[str, str],
    stability: dict | None,
) -> dict:
    from scipy.cluster.hierarchy import fcluster

    labels = fcluster(Z, target, criterion="maxclust")
    sil = _silhouette_samples(dist, labels)
    co_assoc = np.asarray(stability["co_association_matrix"]) if stability is not None else None
    clusters = []
    for label in np.unique(labels):
        indices = np.flatnonzero(labels == label)
        members = [available[i] for i in indices]
        pairs = np.triu_indices(len(indices), k=1)
        sub_dist = dist[np.ix_(indices, indices)]
        representative = available[indices[sub_dist.mean(axis=1).argmin()]]
        cluster = {
            "id": int(label),
            "tickers": members,
            "categories": sorted({ticker_to_cat[t] for t in members if t in ticker_to_cat}),
            "representative": representative,
            "correlation_representative": representative,
            "avg_intra_corr": round(float(corr[np.ix_(indices, indices)][pairs].mean()), 4)
            if len(indices) > 1
            else 0.0,
            "avg_return": round(float(ann_returns[members].mean()), 4),
            "avg_volatility": round(float(ann_vol[members].mean()), 4),
        }
        if co_assoc is not None:
            cluster["stability"] = (
                round(float(co_assoc[np.ix_(indices, indices)][pairs].mean()), 4) if len(indices) > 1 else 0.0
            )
        clusters.append(cluster)
    cut = {
        "target": target,
        "n_clusters": len(clusters),
        "cluster_labels": {ticker: int(labels[i]) for i, ticker in enumerate(available)},
        "clusters": clusters,
        "silhouette_score": round(float(sil.mean()), 4),
        "silhouette_per_ticker": {ticker: round(float(sil[i]), 4) for i, ticker in enumerate(available)},
    }
    if stability is not None:
        cut["stability"] = stability
    return cut


class UniverseClusterer:
    def __init__(self, data_dir: str, data_source: str = "yfinance", provider=None):
        self.data_dir = data_dir
        self.data_source = data_source
        self.provider = provider
        self._stream_download_outcome: tuple[tuple[str, ...], frozenset[str], frozenset[str]] | None = None
        self._last_history_dropped: tuple[str, ...] = ()

    def _resolve_tickers(self, categories: list[str]) -> tuple[list[str], dict[str, str], dict[str, str]]:
        cats = categories if categories else list(ETF_UNIVERSE.keys())
        tickers = []
        ticker_to_cat = {}
        ticker_to_name = {}
        seen = set()

        for cat in cats:
            if cat not in ETF_UNIVERSE:
                continue
            for entry in ETF_UNIVERSE[cat]:
                t = entry["ticker"]
                if t not in seen:
                    tickers.append(t)
                    ticker_to_cat[t] = cat
                    ticker_to_name[t] = entry["name"]
                    seen.add(t)

        return tickers, ticker_to_cat, ticker_to_name

    @contextmanager
    def _downloads(self, tickers: list[str]) -> Iterator[list[tuple[str, Future[str]]]]:
        workers = SHARADAR_DOWNLOAD_WORKERS if self.data_source == "sharadar" else 1
        executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="explore-download")
        try:
            yield [
                (
                    ticker,
                    executor.submit(
                        download_ticker,
                        ticker,
                        self.data_dir,
                        data_source=self.data_source,
                        provider=self.provider,
                    ),
                )
                for ticker in tickers
            ]
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    def _validate_downloaded_price_currency(self, ticker: str, csv_path: str) -> None:
        effective_source = _effective_ticker_data_source(ticker, self.data_source)
        currency = _read_ticker_manifest(csv_path, ticker, effective_source)["price_currency"]
        _require_usd_price_currencies([ticker], {ticker: currency})

    def _filter_history(
        self,
        available: list[str],
        failed: list[str],
        min_history_years: int,
        denomination: str = "USD",
    ) -> tuple[list[str], list[str], pd.DataFrame]:
        self._last_history_dropped = ()
        min_months = min_history_years * 12

        ticker_ranges: dict[str, tuple[pd.Timestamp, pd.Timestamp]] = {}
        for t in available:
            effective_source = _effective_ticker_data_source(t, self.data_source)
            path = _ticker_csv_path(self.data_dir, t, effective_source)
            monthly = _load_monthly_price_levels(path, t, require_close=True)
            dates = pd.DatetimeIndex(monthly.index[1:])
            if len(dates) == 0:
                raise ClusterInputError(f"{t} has no computable monthly returns")
            ticker_ranges[t] = (dates.min(), dates.max())

        working = list(available)
        auxiliary_start: pd.Timestamp | None = None
        auxiliary_end: pd.Timestamp | None = None
        if denomination == "EUR":
            fx = fx_monthly_returns(self.data_dir)
            if len(fx) == 0:
                raise ClusterInputError("EUR/USD history has no computable monthly returns")
            auxiliary_start = fx.index.min().to_timestamp("M")
            auxiliary_end = fx.index.max().to_timestamp("M")

        def _overlap_months(names: list[str]) -> tuple[int, pd.Timestamp, pd.Timestamp]:
            starts = [ticker_ranges[t][0] for t in names]
            ends = [ticker_ranges[t][1] for t in names]
            if auxiliary_start is not None:
                starts.append(auxiliary_start)
            if auxiliary_end is not None:
                ends.append(auxiliary_end)
            join_start = max(starts)
            join_end = min(ends)
            if join_end < join_start:
                return 0, join_start, join_end
            months = (join_end.year - join_start.year) * 12 + join_end.month - join_start.month + 1
            return months, join_start, join_end

        current_months, _current_start, _current_end = _overlap_months(working)
        if current_months < min_months:
            candidate_starts = {ticker_ranges[ticker][0].to_period("M") for ticker in working}
            if auxiliary_start is not None:
                candidate_starts.add(auxiliary_start.to_period("M"))

            auxiliary_start_period = auxiliary_start.to_period("M") if auxiliary_start is not None else None
            auxiliary_end_period = auxiliary_end.to_period("M") if auxiliary_end is not None else None
            candidates: list[tuple[tuple[int, int, int], list[str]]] = []
            for window_start in sorted(candidate_starts):
                window_end = window_start + (min_months - 1)
                if auxiliary_start_period is not None and window_start < auxiliary_start_period:
                    continue
                if auxiliary_end_period is not None and window_end > auxiliary_end_period:
                    continue
                selected = [
                    ticker
                    for ticker in working
                    if ticker_ranges[ticker][0].to_period("M") <= window_start
                    and ticker_ranges[ticker][1].to_period("M") >= window_end
                ]
                if not selected:
                    continue
                overlap, _selected_start, selected_end = _overlap_months(selected)
                candidates.append(((len(selected), overlap, selected_end.to_period("M").ordinal), selected))

            if candidates:
                _score, working = max(candidates, key=lambda item: item[0])

        dropped_for_history = [ticker for ticker in available if ticker not in working]
        self._last_history_dropped = tuple(dropped_for_history)

        available = working
        failed = failed + dropped_for_history

        final_months, final_start, final_end = _overlap_months(available)
        if len(available) < 3:
            raise ClusterInputError(
                f"After filtering for {min_history_years}yr history, only {len(available)} tickers remain (need >= 3)"
            )
        if final_months < min_months:
            boundary = "EUR/USD FX" if denomination == "EUR" else "selected ticker"
            raise ClusterInputError(
                f"Only {final_months} nominal monthly returns overlap from {final_start.to_period('M')} to "
                f"{final_end.to_period('M')} (need >= {min_months} for {min_history_years}yr); "
                f"the limiting {boundary} history cannot be expanded while retaining at least 3 ETFs"
            )

        returns_df = load_nominal_returns(self.data_dir, available, self.data_source, denomination)
        if len(returns_df) < min_months:
            raise ClusterInputError(
                f"After {denomination} denomination alignment, only {len(returns_df)} monthly returns remain "
                f"(need >= {min_months} for {min_history_years}yr history)"
            )
        return available, failed, returns_df

    def _build_result(
        self,
        config: ClusterConfig,
        available: list[str],
        failed: list[str],
        returns_df: pd.DataFrame,
        ticker_to_cat: dict[str, str],
        ticker_to_name: dict[str, str],
        elapsed: float,
        skip_stability: bool = False,
        precomputed_hierarchy: dict | None = None,
        precomputed_bootstrap: dict | None = None,
    ) -> dict:
        from scipy.cluster.hierarchy import fcluster, leaves_list, linkage
        from scipy.spatial.distance import squareform

        n = len(available)
        total_months = len(returns_df)

        _features, corr, dist = _correlation_geometry(returns_df)

        condensed = squareform(dist, checks=False)
        method = config.linkage_method if config.linkage_method in {"ward", "complete", "average", "single"} else "ward"
        Z = linkage(condensed, method=method)

        if config.n_clusters > 0:
            target_n_clusters = min(config.n_clusters, n - 1)
            cluster_count_mode = "fixed"
            hierarchy_diagnostic = None
        elif precomputed_hierarchy is not None:
            hierarchy_diagnostic = precomputed_hierarchy
            cluster_count_mode = "hierarchy_bootstrap"
            candidate = hierarchy_diagnostic.get("elbow_diagnostic", {}).get("candidate_k")
            target_n_clusters = candidate if isinstance(candidate, int) else 1
        else:
            hierarchy_diagnostic = _hierarchy_selection_diagnostic(
                dist,
                Z,
                max_k=min(config.max_clusters, n - 1),
                linkage_method=method,
            )
            cluster_count_mode = "hierarchy_bootstrap"
            candidate = hierarchy_diagnostic["elbow_diagnostic"].get("candidate_k")
            target_n_clusters = candidate if isinstance(candidate, int) else 1

        elbow_search_diagnostic = (
            hierarchy_diagnostic.get("elbow_diagnostic") if cluster_count_mode == "hierarchy_bootstrap" else None
        )
        audit_elbow = bool(
            isinstance(elbow_search_diagnostic, dict) and elbow_search_diagnostic.get("eligible_for_bootstrap", False)
        )

        bootstrap_analysis = precomputed_bootstrap
        if bootstrap_analysis is None and not skip_stability and config.stability_bootstrap > 0 and n >= 3:
            bootstrap_analysis = _run_bootstrap_hierarchy_analysis(
                returns_df=returns_df,
                original_Z=Z,
                target_counts=_bootstrap_target_counts(config, n, hierarchy_diagnostic),
                linkage_method=method,
                n_bootstrap=config.stability_bootstrap,
                block_min=config.block_min,
                block_max=config.block_max,
                random_seed=(config.random_seed + 1) % (2**32),
                max_k=min(config.max_clusters, n - 1) if audit_elbow else None,
                elbow_search_diagnostic=elbow_search_diagnostic,
                progress_phase="hierarchy_bootstrap" if audit_elbow else "stability",
            )

        elbow_validation = (
            bootstrap_analysis.get("elbow_validation")
            if cluster_count_mode == "hierarchy_bootstrap" and isinstance(bootstrap_analysis, dict)
            else None
        )
        if (
            cluster_count_mode == "hierarchy_bootstrap"
            and elbow_validation is None
            and isinstance(elbow_search_diagnostic, dict)
        ):
            elbow_validation = _summarize_elbow_bootstrap(elbow_search_diagnostic, [])
        automatic_elbow_selected = bool(
            elbow_validation
            and elbow_validation.get("status") == "selected"
            and isinstance(elbow_validation.get("selected_k"), int)
        )
        if automatic_elbow_selected:
            target_n_clusters = int(elbow_validation["selected_k"])

        labels = fcluster(Z, target_n_clusters, criterion="maxclust")
        n_clusters = int(len(np.unique(labels)))
        cluster_count_selection = {
            "mode": cluster_count_mode,
            "requested": config.n_clusters if config.n_clusters > 0 else None,
            "target": int(target_n_clusters),
            "actual": n_clusters,
            "clamped": bool(config.n_clusters > 0 and target_n_clusters != config.n_clusters),
        }
        if cluster_count_mode == "hierarchy_bootstrap":
            cluster_count_selection.update(
                {
                    "selection_status": "elbow_selected" if automatic_elbow_selected else "inconclusive",
                    "selection_method": (
                        "bootstrap_validated_elbow" if automatic_elbow_selected else "hierarchy_elbow"
                    ),
                }
            )
            if elbow_validation is not None:
                cluster_count_selection["elbow_validation"] = elbow_validation
            if automatic_elbow_selected and isinstance(elbow_search_diagnostic, dict):
                cluster_count_selection["elbow_strength"] = round(float(elbow_search_diagnostic["strength"]), 6)

        leaf_order = leaves_list(Z).astype(int)
        ann_returns = returns_df.mean() * 12
        ann_vol = returns_df.std() * np.sqrt(12)
        cuts = {}
        for target in sorted(_bootstrap_target_counts(config, n, hierarchy_diagnostic)):
            stability = None
            if bootstrap_analysis is not None and config.stability_bootstrap > 0:
                stability = bootstrap_analysis["stability_by_target"].get(target)
                if stability is None:
                    raise RuntimeError(f"Hierarchy bootstrap omitted target count {target}")
            cuts[str(target)] = _summarize_hierarchy_cut(
                target, Z, available, corr, dist, ann_returns, ann_vol, ticker_to_cat, stability
            )
        selected = cuts[str(target_n_clusters)]
        history_dropped = list(self._last_history_dropped)
        history_dropped_set = set(history_dropped)
        download_failed = [ticker for ticker in failed if ticker not in history_dropped_set]
        result = {
            **{key: value for key, value in selected.items() if key != "target"},
            "tickers": [available[i] for i in leaf_order],
            "tickers_original_order": list(available),
            "categories": {t: ticker_to_cat.get(t, "") for t in available},
            "names": {t: ticker_to_name.get(t, t) for t in available},
            "correlation_matrix": corr[np.ix_(leaf_order, leaf_order)].tolist(),
            "linkage_matrix": Z.tolist(),
            "cluster_count_selection": cluster_count_selection,
            "cluster_cuts": cuts,
            "hierarchy_diagnostic": hierarchy_diagnostic,
            "gap_statistics": None,
            "history_months": total_months,
            "history_start": str(returns_df.index[0].date()),
            "history_end": str(returns_df.index[-1].date()),
            "tickers_dropped": failed,
            "tickers_download_failed": download_failed,
            "tickers_history_dropped": history_dropped,
            "elapsed_seconds": round(elapsed, 1),
            "denomination": config.denomination,
            "random_seed": config.random_seed,
        }
        return result

    def run(self, config: ClusterConfig) -> dict:
        t0 = time.time()

        all_tickers, ticker_to_cat, ticker_to_name = self._resolve_tickers(config.categories)
        if len(all_tickers) < 3:
            raise ClusterInputError(f"Need at least 3 ETFs to cluster, got {len(all_tickers)}")

        failed = []
        with self._downloads(all_tickers) as downloads:
            for t, download in downloads:
                try:
                    downloaded_path = download.result()
                except Exception as e:
                    if config.denomination == "EUR":
                        raise ClusterInputError(
                            f"EUR Explore requires every selected ticker to have validated USD price data; {t} failed"
                        ) from e
                    print(f"[cluster] Failed to download {t}: {e}")
                    failed.append(t)
                else:
                    self._validate_downloaded_price_currency(t, downloaded_path)

        for t in all_tickers:
            effective_source = _effective_ticker_data_source(t, self.data_source)
            path = _ticker_csv_path(self.data_dir, t, effective_source)
            if not os.path.exists(path) and t not in failed:
                failed.append(t)

        available = [t for t in all_tickers if t not in failed]
        if len(available) < 3:
            raise ClusterInputError(f"Only {len(available)} tickers downloaded successfully, need >= 3")

        available, failed, returns_df = self._filter_history(
            available,
            failed,
            config.min_history_years,
            config.denomination,
        )

        elapsed = time.time() - t0
        return self._build_result(
            config,
            available,
            failed,
            returns_df,
            ticker_to_cat,
            ticker_to_name,
            elapsed,
        )

    def run_streaming(self, config: ClusterConfig):
        from scipy.cluster.hierarchy import linkage
        from scipy.spatial.distance import squareform

        t0 = time.time()
        self._stream_download_outcome = None

        all_tickers, ticker_to_cat, ticker_to_name = self._resolve_tickers(config.categories)
        if len(all_tickers) < 3:
            raise ClusterInputError(f"Need at least 3 ETFs to cluster, got {len(all_tickers)}")

        total_dl = len(all_tickers)
        failed = []

        with self._downloads(all_tickers) as downloads:
            for i, (t, download) in enumerate(downloads):
                yield {"type": "progress", "phase": "download", "ticker": t, "current": i + 1, "total": total_dl}
                try:
                    downloaded_path = download.result()
                except Exception as e:
                    if config.denomination == "EUR":
                        raise ClusterInputError(
                            f"EUR Explore requires every selected ticker to have validated USD price data; {t} failed"
                        ) from e
                    print(f"[cluster] Failed to download {t}: {e}")
                    failed.append(t)
                else:
                    self._validate_downloaded_price_currency(t, downloaded_path)
        yield {"type": "progress", "phase": "download_done"}

        available = [t for t in all_tickers if t not in failed]
        if len(available) < 3:
            raise ClusterInputError(f"Only {len(available)} tickers downloaded successfully, need >= 3")

        self._stream_download_outcome = (tuple(all_tickers), frozenset(available), frozenset(failed))
        yield {"type": "progress", "phase": "filtering", "detail": f"Loading {len(available)} tickers..."}

        available, failed, returns_df = self._filter_history(
            available,
            failed,
            config.min_history_years,
            config.denomination,
        )

        method = config.linkage_method if config.linkage_method in {"ward", "complete", "average", "single"} else "ward"
        _features, _, dist = _correlation_geometry(returns_df)
        Z = linkage(squareform(dist, checks=False), method=method)

        precomputed_hierarchy = None
        if config.n_clusters == 0:
            precomputed_hierarchy = _hierarchy_selection_diagnostic(
                dist,
                Z,
                linkage_method=method,
                max_k=min(config.max_clusters, len(available) - 1),
            )

        precomputed_bootstrap = None
        n = len(available)
        if config.stability_bootstrap > 0 and n >= 3:
            elbow_search_diagnostic = (
                precomputed_hierarchy.get("elbow_diagnostic") if isinstance(precomputed_hierarchy, dict) else None
            )
            audit_elbow = bool(
                isinstance(elbow_search_diagnostic, dict)
                and elbow_search_diagnostic.get("eligible_for_bootstrap", False)
            )
            progress_phase = "hierarchy_bootstrap" if audit_elbow else "stability"
            yield {
                "type": "progress",
                "phase": progress_phase,
                "current": 0,
                "total": config.stability_bootstrap,
            }
            for message in _bootstrap_hierarchy_analysis_streaming(
                returns_df=returns_df,
                original_Z=Z,
                target_counts=_bootstrap_target_counts(config, n, precomputed_hierarchy),
                linkage_method=method,
                n_bootstrap=config.stability_bootstrap,
                block_min=config.block_min,
                block_max=config.block_max,
                random_seed=(config.random_seed + 1) % (2**32),
                max_k=min(config.max_clusters, n - 1) if audit_elbow else None,
                elbow_search_diagnostic=elbow_search_diagnostic,
                progress_phase=progress_phase,
            ):
                if message["type"] == "progress":
                    yield message
                elif message["type"] == "bootstrap_result":
                    precomputed_bootstrap = message["analysis"]

        yield {
            "type": "progress",
            "phase": "clustering",
            "detail": f"Building clusters for {len(available)} tickers...",
        }

        elapsed = time.time() - t0
        result = self._build_result(
            config,
            available,
            failed,
            returns_df,
            ticker_to_cat,
            ticker_to_name,
            elapsed,
            precomputed_hierarchy=precomputed_hierarchy,
            precomputed_bootstrap=precomputed_bootstrap,
        )

        result["elapsed_seconds"] = round(time.time() - t0, 1)

        yield {"type": "done", "data": result}
