from __future__ import annotations

import os
from dataclasses import fields

import numpy as np
import pandas as pd

from server.features.stock_selection.stock_screening import (
    compute_fscore_financial,
    compute_fscore_nonfinancial,
    compute_quality_metrics,
)
from server.platform.market_data.downloads import _write_ticker_manifest


class MockYfinanceTicker:
    def __init__(self, financials, balance_sheet, cashflow, info=None):
        self._financials = financials
        self._balance_sheet = balance_sheet
        self._cashflow = cashflow
        self._info = info or {}

    @property
    def financials(self):
        return self._financials

    @property
    def balance_sheet(self):
        return self._balance_sheet

    @property
    def cashflow(self):
        return self._cashflow

    @property
    def info(self):
        return self._info


class TestCrossSourceDataFrameStructure:
    def test_income_stmt_structure_matches(self, sharadar_provider_mock, yfinance_equivalent_dfs):
        sharadar_inc = sharadar_provider_mock.statements("TESTCO", "income")
        yf_inc = yfinance_equivalent_dfs[0]

        assert sharadar_inc.shape == yf_inc.shape, f"Shape mismatch: sharadar={sharadar_inc.shape}, yf={yf_inc.shape}"

        assert set(sharadar_inc.index) == set(yf_inc.index), (
            f"Row label mismatch:\n"
            f"  sharadar only: {set(sharadar_inc.index) - set(yf_inc.index)}\n"
            f"  yfinance only: {set(yf_inc.index) - set(sharadar_inc.index)}"
        )

        assert list(sharadar_inc.columns) == list(yf_inc.columns), (
            f"Column date mismatch:\n  sharadar: {list(sharadar_inc.columns)}\n  yfinance: {list(yf_inc.columns)}"
        )

        sharadar_aligned = sharadar_inc.loc[yf_inc.index]
        np.testing.assert_allclose(
            sharadar_aligned.values.astype(float),
            yf_inc.values.astype(float),
            rtol=1e-10,
            err_msg="Income statement values differ between Sharadar and yfinance",
        )

    def test_balance_sheet_structure_matches(self, sharadar_provider_mock, yfinance_equivalent_dfs):
        sharadar_bs = sharadar_provider_mock.statements("TESTCO", "balance")
        yf_bs = yfinance_equivalent_dfs[1]

        assert sharadar_bs.shape == yf_bs.shape, f"Shape mismatch: sharadar={sharadar_bs.shape}, yf={yf_bs.shape}"

        assert set(sharadar_bs.index) == set(yf_bs.index), (
            f"Row label mismatch:\n"
            f"  sharadar only: {set(sharadar_bs.index) - set(yf_bs.index)}\n"
            f"  yfinance only: {set(yf_bs.index) - set(sharadar_bs.index)}"
        )

        assert list(sharadar_bs.columns) == list(yf_bs.columns)

        assert "Cash And Cash Equivalents" in sharadar_bs.index
        assert "Cash Cash Equivalents And Short Term Investments" in sharadar_bs.index
        cash_row = sharadar_bs.loc["Cash And Cash Equivalents"]
        cash_alt_row = sharadar_bs.loc["Cash Cash Equivalents And Short Term Investments"]
        np.testing.assert_allclose(
            cash_row.values.astype(float),
            cash_alt_row.values.astype(float),
            rtol=1e-10,
            err_msg="Both cash rows should have identical values (mapped to cashneq)",
        )

        sharadar_aligned = sharadar_bs.loc[yf_bs.index]
        np.testing.assert_allclose(
            sharadar_aligned.values.astype(float),
            yf_bs.values.astype(float),
            rtol=1e-10,
            err_msg="Balance sheet values differ between Sharadar and yfinance",
        )

    def test_cashflow_structure_matches(self, sharadar_provider_mock, yfinance_equivalent_dfs):
        sharadar_cf = sharadar_provider_mock.statements("TESTCO", "cashflow")
        yf_cf = yfinance_equivalent_dfs[2]

        assert sharadar_cf.shape == yf_cf.shape, f"Shape mismatch: sharadar={sharadar_cf.shape}, yf={yf_cf.shape}"

        assert set(sharadar_cf.index) == set(yf_cf.index), (
            f"Row label mismatch:\n"
            f"  sharadar only: {set(sharadar_cf.index) - set(yf_cf.index)}\n"
            f"  yfinance only: {set(yf_cf.index) - set(sharadar_cf.index)}"
        )

        assert list(sharadar_cf.columns) == list(yf_cf.columns)

        assert "Change In Working Capital" not in sharadar_cf.index
        assert "Change In Working Capital" not in yf_cf.index

        assert "Net Short Term Debt Issuance" not in sharadar_cf.index
        assert "Net Short Term Debt Issuance" not in yf_cf.index

        sharadar_aligned = sharadar_cf.loc[yf_cf.index]
        np.testing.assert_allclose(
            sharadar_aligned.values.astype(float),
            yf_cf.values.astype(float),
            rtol=1e-10,
            err_msg="Cash flow values differ between Sharadar and yfinance",
        )


class TestCrossSourceFScore:
    def test_nonfinancial_fscore_both_sources_identical(self, sharadar_ticker_data, yfinance_equivalent_dfs):
        sharadar_result = compute_fscore_nonfinancial(sharadar_ticker_data)

        yf_mock = MockYfinanceTicker(*yfinance_equivalent_dfs)
        yf_result = compute_fscore_nonfinancial(yf_mock)

        for field in fields(sharadar_result):
            sharadar_val = getattr(sharadar_result, field.name)
            yf_val = getattr(yf_result, field.name)
            assert sharadar_val == yf_val, (
                f"F-Score criterion '{field.name}' differs: sharadar={sharadar_val}, yfinance={yf_val}"
            )

        assert sharadar_result.score == yf_result.score, (
            f"Total non-financial F-Score differs: sharadar={sharadar_result.score}, yfinance={yf_result.score}"
        )

    def test_financial_fscore_both_sources_identical(self, sharadar_ticker_data, yfinance_equivalent_dfs):
        sharadar_result = compute_fscore_financial(sharadar_ticker_data)

        yf_mock = MockYfinanceTicker(*yfinance_equivalent_dfs)
        yf_result = compute_fscore_financial(yf_mock)

        for field in fields(sharadar_result):
            sharadar_val = getattr(sharadar_result, field.name)
            yf_val = getattr(yf_result, field.name)
            assert sharadar_val == yf_val, (
                f"Financial F-Score criterion '{field.name}' differs: sharadar={sharadar_val}, yfinance={yf_val}"
            )

        assert sharadar_result.score == yf_result.score


class TestCrossSourceQualityMetrics:
    def test_quality_metrics_match(self, sharadar_ticker_data, yfinance_equivalent_dfs, sharadar_sf1_rows):
        latest_row = sharadar_sf1_rows[0]
        market_cap = float(latest_row["price"]) * float(latest_row["sharesbas"])
        info = {"marketCap": market_cap}

        sharadar_metrics = compute_quality_metrics(sharadar_ticker_data, info=info)

        yf_mock = MockYfinanceTicker(*yfinance_equivalent_dfs, info=info)
        yf_metrics = compute_quality_metrics(yf_mock, info=info)

        assert set(sharadar_metrics.keys()) == set(yf_metrics.keys()), (
            f"Metric key mismatch:\n"
            f"  sharadar only: {set(sharadar_metrics.keys()) - set(yf_metrics.keys())}\n"
            f"  yfinance only: {set(yf_metrics.keys()) - set(sharadar_metrics.keys())}"
        )

        for key in sharadar_metrics:
            sharadar_val = sharadar_metrics[key]
            yf_val = yf_metrics[key]
            np.testing.assert_allclose(
                sharadar_val,
                yf_val,
                rtol=1e-3,
                atol=0.001,
                err_msg=f"Quality metric '{key}' differs: sharadar={sharadar_val}, yfinance={yf_val}",
            )


class TestCrossSourcePrices:
    def test_monthly_returns_identical_from_same_csv_data(self, tmp_path):
        from server.features.retirement.engine import load_data

        rng = np.random.default_rng(seed=42)
        n = 120
        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        close = 100 * np.cumprod(1 + rng.normal(0.008, 0.04, n))
        adj_close = close * 1.02

        csv_data = pd.DataFrame({"Date": dates, "Close": close, "Adj Close": adj_close, "Dividends": 0.0})

        for subdir in ["yahoo", "sharadar"]:
            d = os.path.join(str(tmp_path), "cache", subdir)
            os.makedirs(d, exist_ok=True)
            ticker_path = os.path.join(d, "SPY.csv")
            csv_data.to_csv(ticker_path, index=False)
            data_source = "yfinance" if subdir == "yahoo" else "sharadar"
            _write_ticker_manifest(ticker_path, "SPY", data_source, "1990-01-01", "USD")

        inf_dir = os.path.join(str(tmp_path), "cache", "inflation")
        os.makedirs(inf_dir, exist_ok=True)
        cpi = 100 * np.cumprod(1 + rng.normal(0.002, 0.001, n))
        pd.DataFrame({"Date": dates, "CPI": cpi}).to_csv(os.path.join(inf_dir, "inflation.csv"), index=False)

        ret_yf, cpi_yf = load_data(str(tmp_path), ["SPY"], "yfinance")
        ret_sh, cpi_sh = load_data(str(tmp_path), ["SPY"], "sharadar")

        pd.testing.assert_frame_equal(ret_yf, ret_sh)
        pd.testing.assert_series_equal(cpi_yf, cpi_sh)
