from __future__ import annotations

import numpy as np
import pytest

from server.features.stock_selection.stock_screening import (
    ScreeningDataUnavailable,
    TickerData,
    _get_eps_momentum,
    _get_ffo_momentum,
    compute_fscore_financial,
    compute_fscore_nonfinancial,
    compute_fscore_sma,
    compute_momentum_score,
    compute_quality_metrics,
)
from server.features.stock_selection.valuation import calculate_fcfe, calculate_roic
from tests.market_fixture import MarketFixture, fiscal_year_end

_DEFAULT_META = {
    "name": "Test Co",
    "sector": "Technology",
    "sicindustry": "Services-Prepackaged Software",
    "category": "Domestic Common Stock",
    "exchange": "NASDAQ",
    "table": "SEP",
    "isdelisted": "N",
}


def _make_ticker_data(ticker, sf1_rows, meta=None):
    fixture = MarketFixture(
        sf1={ticker: [{"ticker": ticker, "dimension": "MRY", **row} for row in sf1_rows]},
        meta={ticker: {"ticker": ticker, **(meta or _DEFAULT_META)}},
    )
    return TickerData(ticker, source="sharadar", provider=fixture.provider())


class TestFScoreNonFinancialFromSharadar:
    def test_perfect_score(self, sharadar_ticker_data):
        bd = compute_fscore_nonfinancial(sharadar_ticker_data)

        assert bd.roa_positive == 1
        assert bd.cfo_positive == 1
        assert bd.delta_roa_positive == 1
        assert bd.accruals_quality == 1

        assert bd.delta_leverage_neg == 1
        assert bd.current_ratio_above_thresh == 1
        assert bd.delta_current_ratio_pos == 1
        assert bd.no_dilution == 1
        assert bd.net_debt_ebitda_ok == 1

        assert bd.gross_margin_above_thresh == 1
        assert bd.delta_gross_margin_pos == 1
        assert bd.delta_asset_turnover_pos == 1

        assert bd.equity_positive == 1
        assert bd.delta_equity_pos == 1
        assert bd.eps_positive == 1
        assert bd.delta_eps_pos == 1
        assert bd.net_income_positive == 1
        assert bd.delta_net_income_pos == 1

        assert bd.score == 18

    def test_zero_score_adversarial(self, tmp_path):
        rows = [
            {
                "reportperiod": fiscal_year_end(),
                "calendardate": fiscal_year_end(),
                "datekey": fiscal_year_end(),
                "revenue": 800_000_000,
                "netinc": -50_000_000,
                "netinccmn": -50_000_000,
                "gp": 100_000_000,
                "opinc": -20_000_000,
                "ebitda": 50_000_000,
                "ebit": -20_000_000,
                "eps": -1.5,
                "epsdil": -2.0,
                "shareswa": 30_000_000,
                "shareswadil": 32_000_000,
                "taxexp": 0,
                "ebt": -50_000_000,
                "assets": 2_000_000_000,
                "equity": 700_000_000,
                "debt": 600_000_000,
                "debtnc": 500_000_000,
                "assetsc": 300_000_000,
                "liabilitiesc": 350_000_000,
                "cashneq": 50_000_000,
                "sharesbas": 30_000_000,
                "investmentsc": 10_000_000,
                "goodwill": 100_000_000,
                "intangibles": 50_000_000,
                "ncfo": -30_000_000,
                "capex": -40_000_000,
                "fcf": -70_000_000,
                "depamor": 30_000_000,
                "ncfdiv": 0,
                "ncfdebt": 50_000_000,
                "ncfcommon": 10_000_000,
                "price": 50.0,
            },
            {
                "reportperiod": fiscal_year_end(1),
                "calendardate": fiscal_year_end(1),
                "datekey": fiscal_year_end(1),
                "revenue": 1_000_000_000,
                "netinc": -20_000_000,
                "netinccmn": -20_000_000,
                "gp": 220_000_000,
                "opinc": 50_000_000,
                "ebitda": 100_000_000,
                "ebit": 50_000_000,
                "eps": -0.5,
                "epsdil": -0.8,
                "shareswa": 25_000_000,
                "shareswadil": 26_000_000,
                "taxexp": 0,
                "ebt": -20_000_000,
                "assets": 2_000_000_000,
                "equity": 800_000_000,
                "debt": 500_000_000,
                "debtnc": 400_000_000,
                "assetsc": 400_000_000,
                "liabilitiesc": 300_000_000,
                "cashneq": 100_000_000,
                "sharesbas": 25_000_000,
                "investmentsc": 20_000_000,
                "goodwill": 100_000_000,
                "intangibles": 50_000_000,
                "ncfo": 50_000_000,
                "capex": -30_000_000,
                "fcf": 20_000_000,
                "depamor": 25_000_000,
                "ncfdiv": -10_000_000,
                "ncfdebt": 5_000_000,
                "ncfcommon": 0,
                "price": 80.0,
            },
        ]
        td = _make_ticker_data("BADCO", rows)
        bd = compute_fscore_nonfinancial(td)

        assert bd.roa_positive == 0
        assert bd.cfo_positive == 0
        assert bd.delta_roa_positive == 0

        assert bd.delta_leverage_neg == 0
        assert bd.current_ratio_above_thresh == 0
        assert bd.delta_current_ratio_pos == 0
        assert bd.no_dilution == 0
        assert bd.net_debt_ebitda_ok == 0

        assert bd.gross_margin_above_thresh == 0
        assert bd.delta_gross_margin_pos == 0
        assert bd.delta_asset_turnover_pos == 0

        assert bd.equity_positive == 1
        assert bd.delta_equity_pos == 0
        assert bd.eps_positive == 0
        assert bd.delta_eps_pos == 0
        assert bd.net_income_positive == 0
        assert bd.delta_net_income_pos == 0

        assert bd.score == 2

    def test_partial_score_profitability_only(self, tmp_path):
        rows = [
            {
                "reportperiod": fiscal_year_end(),
                "calendardate": fiscal_year_end(),
                "datekey": fiscal_year_end(),
                "revenue": 500_000_000,
                "netinc": 60_000_000,
                "netinccmn": 60_000_000,
                "gp": 80_000_000,
                "opinc": 30_000_000,
                "ebitda": 10_000_000,
                "ebit": 30_000_000,
                "eps": -0.5,
                "epsdil": -0.5,
                "shareswa": 30_000_000,
                "shareswadil": 32_000_000,
                "taxexp": 10_000_000,
                "ebt": 70_000_000,
                "assets": 2_000_000_000,
                "equity": -50_000_000,
                "debt": 700_000_000,
                "debtnc": 600_000_000,
                "assetsc": 200_000_000,
                "liabilitiesc": 300_000_000,
                "cashneq": 50_000_000,
                "sharesbas": 30_000_000,
                "investmentsc": 10_000_000,
                "goodwill": 0,
                "intangibles": 0,
                "ncfo": 100_000_000,
                "capex": -30_000_000,
                "fcf": 70_000_000,
                "depamor": 20_000_000,
                "ncfdiv": 0,
                "ncfdebt": 50_000_000,
                "ncfcommon": 0,
                "price": 40.0,
            },
            {
                "reportperiod": fiscal_year_end(1),
                "calendardate": fiscal_year_end(1),
                "datekey": fiscal_year_end(1),
                "revenue": 600_000_000,
                "netinc": 40_000_000,
                "netinccmn": 40_000_000,
                "gp": 130_000_000,
                "opinc": 20_000_000,
                "ebitda": 40_000_000,
                "ebit": 20_000_000,
                "eps": 1.0,
                "epsdil": 1.0,
                "shareswa": 25_000_000,
                "shareswadil": 26_000_000,
                "taxexp": 5_000_000,
                "ebt": 45_000_000,
                "assets": 2_000_000_000,
                "equity": -100_000_000,
                "debt": 600_000_000,
                "debtnc": 500_000_000,
                "assetsc": 250_000_000,
                "liabilitiesc": 350_000_000,
                "cashneq": 40_000_000,
                "sharesbas": 25_000_000,
                "investmentsc": 5_000_000,
                "goodwill": 0,
                "intangibles": 0,
                "ncfo": 70_000_000,
                "capex": -25_000_000,
                "fcf": 45_000_000,
                "depamor": 18_000_000,
                "ncfdiv": 0,
                "ncfdebt": 30_000_000,
                "ncfcommon": 0,
                "price": 50.0,
            },
        ]
        td = _make_ticker_data("PROFCO", rows)
        bd = compute_fscore_nonfinancial(td)

        assert bd.roa_positive == 1
        assert bd.cfo_positive == 1
        assert bd.delta_roa_positive == 1
        assert bd.accruals_quality == 1

        assert bd.delta_leverage_neg == 0
        assert bd.current_ratio_above_thresh == 0
        assert bd.delta_current_ratio_pos == 0
        assert bd.no_dilution == 0
        assert bd.net_debt_ebitda_ok == 0

        assert bd.gross_margin_above_thresh == 0
        assert bd.delta_gross_margin_pos == 0
        assert bd.delta_asset_turnover_pos == 0

        assert bd.equity_positive == 0
        assert bd.delta_equity_pos == 1
        assert bd.eps_positive == 0
        assert bd.delta_eps_pos == 0
        assert bd.net_income_positive == 1
        assert bd.delta_net_income_pos == 1

        assert bd.score == 7

    def test_period_offset_uses_older_data(self, sharadar_ticker_data):
        bd = compute_fscore_nonfinancial(sharadar_ticker_data, period_offset=1)

        assert bd.delta_roa_positive == 1
        assert bd.roa_positive == 1
        assert bd.cfo_positive == 1
        assert bd.net_debt_ebitda_ok == 0

        assert bd.score == 17

    def test_single_year_no_deltas(self, tmp_path):
        single_row = [
            {
                "reportperiod": fiscal_year_end(),
                "calendardate": fiscal_year_end(),
                "datekey": fiscal_year_end(),
                "revenue": 1_200_000_000,
                "netinc": 120_000_000,
                "netinccmn": 120_000_000,
                "gp": 500_000_000,
                "opinc": 240_000_000,
                "ebitda": 294_000_000,
                "ebit": 240_000_000,
                "eps": 5.0,
                "epsdil": 4.8,
                "shareswa": 25_000_000,
                "shareswadil": 26_000_000,
                "taxexp": 36_000_000,
                "ebt": 228_000_000,
                "assets": 2_000_000_000,
                "equity": 900_000_000,
                "debt": 460_000_000,
                "debtnc": 360_000_000,
                "assetsc": 640_000_000,
                "liabilitiesc": 280_000_000,
                "cashneq": 170_000_000,
                "sharesbas": 25_000_000,
                "investmentsc": 30_000_000,
                "goodwill": 100_000_000,
                "intangibles": 50_000_000,
                "ncfo": 270_000_000,
                "capex": -90_000_000,
                "fcf": 180_000_000,
                "depamor": 54_000_000,
                "ncfdiv": -50_000_000,
                "ncfdebt": 20_000_000,
                "ncfcommon": -15_000_000,
                "price": 120.0,
            },
        ]
        td = _make_ticker_data("ONEYEAR", single_row)
        with pytest.raises(ScreeningDataUnavailable, match="2 complete annual periods"):
            compute_fscore_nonfinancial(td)


class TestFScoreFinancialFromSharadar:
    def test_financial_fscore_all_pass(self, sharadar_ticker_data):
        bd = compute_fscore_financial(sharadar_ticker_data)

        assert bd.roe_positive == 1
        assert bd.delta_roe_pos == 1
        assert bd.no_dilution == 1
        assert bd.equity_positive == 1
        assert bd.delta_equity_pos == 1
        assert bd.eps_positive == 1
        assert bd.delta_eps_pos == 1
        assert bd.net_income_positive == 1
        assert bd.delta_net_income_pos == 1

        assert bd.score == 9

    def test_financial_missing_balance_sheet(self, tmp_path):
        minimal_rows = [
            {
                "reportperiod": fiscal_year_end(),
                "calendardate": fiscal_year_end(),
                "datekey": fiscal_year_end(),
                "revenue": 500_000_000,
                "netinccmn": 50_000_000,
                "epsdil": 1.9,
                "shareswa": 25_000_000,
            },
        ]
        td = _make_ticker_data(
            "NOBALANCE",
            minimal_rows,
            {
                "name": "No Balance Sheet Co",
                "sector": "Financials",
                "sicindustry": "Banking",
                "category": "Domestic Common Stock",
                "exchange": "NYSE",
                "table": "SEP",
                "isdelisted": "N",
            },
        )

        with pytest.raises(ScreeningDataUnavailable):
            compute_fscore_financial(td)


class TestFScoreSMAFromSharadar:
    def test_sma_3_periods(self, sharadar_ticker_data):
        sma_val, scores, warning = compute_fscore_sma(sharadar_ticker_data, asset_type="stock")

        assert len(scores) == 2
        assert scores[0] == 18
        assert scores[1] == 17
        assert sma_val == pytest.approx(17.5)
        assert warning is None

    def test_sma_capped_by_requested_periods(self, sharadar_ticker_data):
        sma_val, scores, warning = compute_fscore_sma(sharadar_ticker_data, asset_type="stock", sma_periods=1)

        assert len(scores) == 1
        assert scores[0] == 18
        assert sma_val == pytest.approx(18.0)
        assert warning is None


class TestQualityMetricsFromSharadar:
    def test_roe(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert metrics["roe"] == pytest.approx(0.1333, abs=0.0001)

    def test_roic_from_quality_metrics(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert "roic" in metrics
        assert metrics["roic"] == pytest.approx(0.1713, abs=0.005)

    def test_debt_to_equity(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert metrics["debt_to_equity"] == pytest.approx(0.51, abs=0.01)

    def test_current_ratio(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert metrics["current_ratio"] == pytest.approx(2.29, abs=0.01)

    def test_revenue_growth_yoy(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert metrics["revenue_growth_yoy"] == pytest.approx(0.0909, abs=0.0001)

    def test_revenue_growth_3y_cagr(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert "revenue_growth_3y_cagr" not in metrics

    def test_revenue_growth_3y_cagr_with_4_years(self, tmp_path, sharadar_sf1_rows):
        rows = list(sharadar_sf1_rows)
        rows.append(
            {
                "reportperiod": fiscal_year_end(3),
                "calendardate": fiscal_year_end(3),
                "datekey": fiscal_year_end(3),
                "revenue": 900_000_000,
                "netinc": 90_000_000,
                "netinccmn": 90_000_000,
                "gp": 350_000_000,
                "opinc": 180_000_000,
                "ebitda": 230_000_000,
                "ebit": 180_000_000,
                "eps": 3.8,
                "epsdil": 3.6,
                "shareswa": 25_000_000,
                "shareswadil": 26_000_000,
                "taxexp": 27_000_000,
                "ebt": 171_000_000,
                "assets": 2_000_000_000,
                "equity": 750_000_000,
                "debt": 520_000_000,
                "debtnc": 420_000_000,
                "assetsc": 580_000_000,
                "liabilitiesc": 310_000_000,
                "cashneq": 140_000_000,
                "sharesbas": 25_000_000,
                "investmentsc": 15_000_000,
                "goodwill": 100_000_000,
                "intangibles": 50_000_000,
                "ncfo": 240_000_000,
                "capex": -75_000_000,
                "fcf": 165_000_000,
                "depamor": 48_000_000,
                "ncfdiv": -65_000_000,
                "ncfdebt": 5_000_000,
                "ncfcommon": 0,
                "price": 90.0,
            }
        )
        td = _make_ticker_data("FOURYR", rows)
        metrics = compute_quality_metrics(td)

        expected_cagr = (1_200_000_000 / 900_000_000) ** (1 / 3) - 1
        assert metrics["revenue_growth_3y_cagr"] == pytest.approx(expected_cagr, abs=0.0001)

    def test_gross_margin(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert metrics["gross_margin"] == pytest.approx(0.4167, abs=0.0001)

    def test_operating_margin(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert metrics["operating_margin"] == pytest.approx(0.2000, abs=0.0001)

    def test_net_margin(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        assert metrics["net_margin"] == pytest.approx(0.1000, abs=0.0001)

    def test_margin_trends(self, sharadar_ticker_data):
        metrics = compute_quality_metrics(sharadar_ticker_data)
        expected_gm_trend = (500e6 / 1.2e9) - (450e6 / 1.1e9)
        assert metrics["gross_margin_trend"] == pytest.approx(expected_gm_trend, abs=0.001)

        expected_om_trend = (240e6 / 1.2e9) - (220e6 / 1.1e9)
        assert metrics["operating_margin_trend"] == pytest.approx(expected_om_trend, abs=0.001)

    def test_fcf_yield(self, sharadar_ticker_data):
        info = sharadar_ticker_data.info
        metrics = compute_quality_metrics(sharadar_ticker_data, info=info)
        expected_yield = 180_000_000 / (120.0 * 25_000_000)
        assert metrics["free_cash_flow_yield"] == pytest.approx(expected_yield, abs=0.001)


class TestMomentumFromSharadar:
    def test_eps_momentum_exact_values(self, sharadar_ticker_data):
        result = _get_eps_momentum(sharadar_ticker_data, periods=3)

        eps_vals = np.array([4.0, 4.4, 4.8])
        expected = compute_momentum_score(eps_vals)
        assert result == pytest.approx(expected, abs=0.001)

    def test_ffo_momentum(self, sharadar_ticker_data):
        result = _get_ffo_momentum(sharadar_ticker_data, periods=3)

        assert result is not None
        assert result > 0

        ffo_vals = np.array([6.0, 6.48, 6.96])
        expected = compute_momentum_score(ffo_vals)
        assert result == pytest.approx(expected, abs=0.001)


class TestValuationFCFEFromSharadar:
    def test_fcfe_components(self, sharadar_ticker_data):
        inc = sharadar_ticker_data.financials
        bs = sharadar_ticker_data.balance_sheet
        cf = sharadar_ticker_data.cashflow

        fcfe, net_income, depreciation, capex, delta_wc, net_debt_issued = calculate_fcfe(inc, bs, cf)

        assert net_income == pytest.approx(120_000_000, rel=1e-6)
        assert depreciation == pytest.approx(54_000_000, rel=1e-6)
        assert capex == pytest.approx(-90_000_000, rel=1e-6)
        assert delta_wc == pytest.approx(-30_000_000, rel=1e-6)
        assert net_debt_issued == pytest.approx(20_000_000, rel=1e-6)

        expected_fcfe = 120e6 + 54e6 + (-90e6) + (-30e6) + 20e6
        assert fcfe == pytest.approx(expected_fcfe, rel=1e-6)
        assert fcfe == pytest.approx(74_000_000, rel=1e-6)

    def test_roic_from_sharadar(self, sharadar_ticker_data):
        inc = sharadar_ticker_data.financials
        bs = sharadar_ticker_data.balance_sheet

        roic, invested_capital = calculate_roic(inc, bs)

        assert roic is not None
        assert invested_capital is not None
        assert invested_capital == pytest.approx(1_180_000_000, rel=0.01)
        assert roic == pytest.approx(0.1713, abs=0.005)
