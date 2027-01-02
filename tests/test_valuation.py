import hashlib
import math
import os
import threading
import time
from datetime import UTC, date, datetime, timedelta
from unittest.mock import MagicMock, patch

import numpy as np
import pandas as pd
import pytest

from server.features.stock_selection import financial_periods
from server.features.stock_selection.financial_periods import (
    FinancialPeriodError,
    aligned_annual_prefix_length,
    annual_report_is_current,
    require_aligned_annual_periods,
    statement_periods,
)
from server.features.stock_selection.valuation import (
    SCENARIO_CAP_DELTA,
    SCENARIO_COE_DELTA,
    SCENARIO_GROWTH_DELTA,
    MarketData,
    ProviderDataUnavailable,
    SourcedFloat,
    TickerResult,
    ValuationConfig,
    ValuationEngine,
    _ddm_h_model,
    _download_cached,
    _latest_positive_close,
    _publish_base_valuation,
    _published_fair_value_identity,
    _valid_market_observation,
    _validated_beta,
    calculate_dividend_metrics,
    calculate_earnings_growth,
    calculate_fcfe,
    calculate_growth_params,
    calculate_roic,
    dcf_two_stage_scenarios,
    ddm_h_model_scenarios,
    detect_asset_type,
    fetch_br_country_risk,
    fetch_br_risk_free_rate,
    fetch_market_data,
    fetch_us_erp,
    fetch_us_risk_free_rate,
    is_brazilian_fii_ticker,
    normalize_ticker,
    project_and_discount_fcfe,
    reverse_dcf,
    reverse_dcf_cap,
    reverse_dcf_coe,
    validate_valuation_result_dict,
    value_etf,
    value_fii,
    value_financial,
    value_reit,
    value_stock,
)
from server.stock_selection_contract import (
    SCREENING_ALGORITHM_VERSION,
    SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
    StockSelectionAbandoned,
    _beta_start_matches,
    _query_start_matches,
    published_finite_value,
)
from tests.market_fixture import fiscal_year_end


class TestAssetTypeDetection:
    def test_us_stocks(self):
        assert detect_asset_type("AAPL") == "stock"
        assert detect_asset_type("MSFT") == "stock"
        assert detect_asset_type("GOOGL") == "stock"
        assert detect_asset_type("BRK.B") == "stock"

    def test_br_fiis(self):
        info = {"quoteType": "EQUITY", "sector": "Real Estate", "industry": "REIT—Diversified"}
        assert detect_asset_type("HGLG11.SA", info) == "fii"
        assert detect_asset_type("XPML11.SA", info) == "fii"
        assert detect_asset_type("KNRI11.SA", info) == "fii"
        assert detect_asset_type("CVBI11B.SA", info) == "fii"
        assert detect_asset_type("HGLG11F.SA", info) == "fii"

    @pytest.mark.parametrize("ticker", ["BOVA11.SA", "IVVB11.SA", "ABCD11.SA"])
    def test_provider_confirmed_brazilian_etfs_are_not_fiis(self, ticker):
        info = {"quoteType": "ETF"}

        assert detect_asset_type(ticker, info) == "etf"
        assert is_brazilian_fii_ticker(ticker, info) is False

    def test_br_stocks_not_fiis(self):
        assert detect_asset_type("PETR4.SA") == "stock"
        assert detect_asset_type("VALE3.SA") == "stock"
        assert detect_asset_type("ITUB4.SA") == "stock"

    def test_normalize_ticker(self):
        assert normalize_ticker("HGLG11") == "HGLG11.SA"
        assert normalize_ticker("hglg11") == "HGLG11.SA"
        assert normalize_ticker("AAPL") == "AAPL"
        assert normalize_ticker("PETR4.SA") == "PETR4.SA"
        assert normalize_ticker("CVBI11B") == "CVBI11B.SA"


class TestValuationResultValidation:
    @staticmethod
    def _success_row(**overrides):
        observed_at = datetime.now(UTC).isoformat()
        values = {
            "ticker": "AAPL",
            "type": "stock",
            "currency": "USD",
            "statement_currency": "USD",
            "price": 100.0,
            "fair_value": 100.0,
            "price_to_fair_value": 1.0,
            "signal": "fair",
            "model": "fcfe",
            "beta": 1.0,
            "cost_of_equity": 0.09,
            "fcfe": 7.0,
            "fcfe_growth": 0.02,
            "fcfe_shares": 1.02,
            "net_income": 8.4,
            "fair_value_bear": 92.53,
            "pfv_bear": 1.081,
            "fair_value_bull": 108.54,
            "pfv_bull": 0.921,
            "data_provenance": {
                "provider": "yfinance",
                "ticker": "AAPL",
                "denominations": {"price_currency": "USD", "statement_currency": "USD"},
                "observations": {
                    key: {
                        "source": "yfinance",
                        "retrieved_at": observed_at,
                        "as_of": observed_at,
                        "sha256": digest * 64,
                    }
                    for key, digest in {
                        "history": "a",
                        "financials": "b",
                        "balance_sheet": "c",
                        "cashflow": "d",
                    }.items()
                },
            },
        }
        values.update(overrides)
        return TickerResult(**values).to_dict()

    @staticmethod
    def _sharadar_success_row():
        row = TestValuationResultValidation._success_row()
        observed_at = datetime.now(UTC).isoformat()
        anchor = pd.Timestamp(observed_at).tz_convert("UTC").normalize().tz_localize(None)
        current_start = (anchor - pd.Timedelta(days=15)).date().isoformat()
        beta_start = (anchor - pd.DateOffset(years=5, months=2)).date().isoformat()
        current_history_key = 'history:{"auto_adjust":false,"period":"5d","timeout":10}'
        metadata_identity = {"provider": "sharadar", "table": "TICKERS", "ticker": "AAPL"}
        sf1_identity = {
            "provider": "sharadar",
            "table": "SF1",
            "ticker": "AAPL",
            "dimension": "MRY",
        }
        current_price_identity = {
            "provider": "sharadar",
            "table": "SEP",
            "ticker": "AAPL",
            "start": current_start,
        }
        beta_price_identity = {
            "provider": "sharadar",
            "table": "SEP",
            "ticker": "AAPL",
            "start": beta_start,
        }
        benchmark_identity = {
            "provider": "sharadar",
            "table": "SFP",
            "ticker": "SPY",
            "start": beta_start,
        }
        row["data_provenance"] = {
            "provider": "sharadar",
            "ticker": "AAPL",
            "denominations": {"price_currency": "USD", "statement_currency": "USD"},
            "source_observation_schema_version": SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
            "observations": {
                **{
                    key: {
                        "source": "sharadar",
                        "retrieved_at": observed_at,
                        "as_of": observed_at,
                        "sha256": digest * 64,
                        "source_identities": (
                            [metadata_identity, current_price_identity]
                            if key == current_history_key
                            else [sf1_identity]
                        ),
                    }
                    for key, digest in {
                        current_history_key: "a",
                        "financials": "b",
                        "balance_sheet": "c",
                        "cashflow": "d",
                    }.items()
                },
                "info": {
                    "source": "sharadar",
                    "retrieved_at": observed_at,
                    "sha256": "e" * 64,
                    "source_identities": [
                        metadata_identity,
                        sf1_identity,
                        beta_price_identity,
                        benchmark_identity,
                    ],
                },
            },
            "source_observations": [
                {
                    "source": "SHARADAR/TICKERS",
                    "identity": metadata_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "1" * 64,
                },
                {
                    "source": "SHARADAR/SF1",
                    "identity": sf1_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "2" * 64,
                },
                {
                    "source": "SHARADAR/SEP",
                    "identity": current_price_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "3" * 64,
                },
                {
                    "source": "SHARADAR/SEP",
                    "identity": beta_price_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "4" * 64,
                },
                {
                    "source": "SHARADAR/SFP",
                    "identity": benchmark_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "5" * 64,
                },
            ],
        }
        return row

    @staticmethod
    def _ddm_success_row(**overrides):
        row = TestValuationResultValidation._success_row(
            ticker="O",
            type="reit",
            model="ddm",
            price=100.0,
            fair_value=119.43,
            price_to_fair_value=0.837,
            signal="undervalued",
            cost_of_equity=0.09,
            beta=1.0,
            annual_dividend=8.0,
            dividend_growth=0.03,
            fair_value_bear=109.93,
            pfv_bear=0.91,
            fair_value_bull=132.06,
            pfv_bull=0.757,
            fcfe=None,
            fcfe_growth=None,
            fcfe_shares=None,
            net_income=None,
        )
        row.update(overrides)
        row["data_provenance"]["ticker"] = "O"
        row["data_provenance"]["observations"] = {
            "history": row["data_provenance"]["observations"]["history"],
            "dividends": row["data_provenance"]["observations"]["cashflow"],
        }
        return row

    def test_fair_value_and_price_ratio_publish_atomically_at_rounding_boundary(self):
        result = TickerResult(ticker="AAPL", type="stock", model="fcfe", price=0.01)
        cfg = ValuationConfig(tickers=["AAPL"])

        assert _published_fair_value_identity(0.01, 25.0) == (None, None)
        assert _publish_base_valuation(result, 25.0, cfg) is False
        assert (result.fair_value, result.price_to_fair_value, result.signal) == (None, None, "n/a")

    def test_fair_value_identity_treats_unavailable_model_output_as_one_unavailable_pair(self):
        assert _published_fair_value_identity(100.0, None) == (None, None)

    def test_ddm_undefined_base_validates_as_unavailable(self):
        result = self._ddm_success_row(
            fair_value=None,
            price_to_fair_value=None,
            signal="n/a",
            fair_value_bear=None,
            pfv_bear=None,
            fair_value_bull=None,
            pfv_bull=None,
        )

        validate_valuation_result_dict(
            result,
            expected_model="ddm",
            perpetual_growth_rate=0.10,
        )

    def test_ddm_valid_base_allows_one_undefined_scenario(self):
        base_value, _warnings = _ddm_h_model(8.0, 0.056, 0.05, 0.03, 5)
        bear_value, bull_value = ddm_h_model_scenarios(8.0, 0.056, 0.05, 0.03, 5)
        assert base_value is not None and bear_value is not None and bull_value is None
        fair_value, price_to_fair_value = _published_fair_value_identity(100.0, base_value)
        fair_value_bear, pfv_bear = _published_fair_value_identity(100.0, bear_value)
        result = self._ddm_success_row(
            cost_of_equity=0.056,
            fair_value=fair_value,
            price_to_fair_value=price_to_fair_value,
            signal="undervalued",
            fair_value_bear=fair_value_bear,
            pfv_bear=pfv_bear,
            fair_value_bull=None,
            pfv_bull=None,
        )

        validate_valuation_result_dict(
            result,
            expected_model="ddm",
            perpetual_growth_rate=0.05,
        )

        result["fair_value_bull"] = 1500.0
        result["pfv_bull"] = 0.067
        with pytest.raises(ValueError, match="inconsistent bull scenario"):
            validate_valuation_result_dict(
                result,
                expected_model="ddm",
                perpetual_growth_rate=0.05,
            )

    def test_boolean_provider_beta_is_unavailable(self):
        with pytest.raises(ProviderDataUnavailable, match="Beta is unavailable"):
            _validated_beta(True)

    def test_sharadar_query_starts_reconstruct_from_end_of_month_request_date(self):
        fetched_at = datetime(2026, 4, 30, 12, tzinfo=UTC)

        assert _beta_start_matches(date(2021, 2, 28), fetched_at, fetched_at)
        assert _query_start_matches(
            'history:{"auto_adjust":false,"period":"5d","timeout":10}',
            date(2026, 4, 15),
            fetched_at,
            fetched_at,
        )

    def test_accepts_complete_versioned_sharadar_model_lineage(self):
        validate_valuation_result_dict(self._sharadar_success_row())

    @pytest.mark.parametrize("statement_currency", [None, "EUR"])
    def test_fcfe_requires_statement_currency_to_match_quote(self, statement_currency):
        result = self._success_row(statement_currency=statement_currency)
        result["data_provenance"]["denominations"]["statement_currency"] = statement_currency

        with pytest.raises(ValueError, match="cross-currency statement model inputs"):
            validate_valuation_result_dict(result)

    def test_provenance_binds_exact_statement_denomination(self):
        result = self._success_row()
        result["data_provenance"]["denominations"]["statement_currency"] = "EUR"

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_ddm_allows_currency_mismatch_only_without_statement_diagnostics(self):
        result = self._ddm_success_row(statement_currency="EUR")
        result["data_provenance"]["denominations"]["statement_currency"] = "EUR"

        validate_valuation_result_dict(result)

        result["price_to_book"] = 1.5
        with pytest.raises(ValueError, match="cross-currency statement diagnostics"):
            validate_valuation_result_dict(result)

    def test_rejects_sharadar_model_lineage_without_beta_benchmark(self):
        result = self._sharadar_success_row()
        result["data_provenance"]["source_observations"] = [
            entry
            for entry in result["data_provenance"]["source_observations"]
            if not (entry["identity"]["table"] == "SFP" and entry["identity"]["ticker"] == "SPY")
        ]

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    @pytest.mark.parametrize("query_kind", ["current", "beta"])
    def test_rejects_sharadar_model_lineage_without_each_distinct_target_price_query(self, query_kind):
        result = self._sharadar_success_row()
        target_starts = sorted(
            entry["identity"]["start"]
            for entry in result["data_provenance"]["source_observations"]
            if entry["identity"]["table"] == "SEP"
        )
        start = target_starts[-1] if query_kind == "current" else target_starts[0]
        result["data_provenance"]["source_observations"] = [
            entry
            for entry in result["data_provenance"]["source_observations"]
            if not (entry["identity"]["table"] == "SEP" and entry["identity"]["start"] == start)
        ]

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    @pytest.mark.parametrize("swap", ["current_beta", "current_momentum", "momentum_beta"])
    def test_rejects_sharadar_price_queries_bound_to_the_wrong_semantic_role(self, swap):
        result = self._sharadar_success_row()
        provenance = result["data_provenance"]
        observed_at = datetime.now(UTC).isoformat()
        anchor = pd.Timestamp(observed_at).tz_convert("UTC").normalize().tz_localize(None)
        momentum_start = (anchor - pd.DateOffset(years=10) - pd.Timedelta(days=7)).date().isoformat()
        momentum_key = 'history:{"auto_adjust":false,"interval":"1mo","period":"10y","timeout":10}'
        metadata = next(
            entry["identity"] for entry in provenance["source_observations"] if entry["identity"]["table"] == "TICKERS"
        )
        momentum_identity = {
            "provider": "sharadar",
            "table": "SEP",
            "ticker": "AAPL",
            "start": momentum_start,
        }
        provenance["observations"][momentum_key] = {
            "source": "sharadar",
            "retrieved_at": observed_at,
            "as_of": observed_at,
            "sha256": "f" * 64,
            "source_identities": [metadata, momentum_identity],
        }
        provenance["source_observations"].append(
            {
                "source": "SHARADAR/SEP",
                "identity": momentum_identity,
                "source_fetched_at": observed_at,
                "sha256": "6" * 64,
            }
        )
        current_key = next(key for key in provenance["observations"] if '"period":"5d"' in key)
        current_sources = provenance["observations"][current_key]["source_identities"]
        momentum_sources = provenance["observations"][momentum_key]["source_identities"]
        beta_sources = provenance["observations"]["info"]["source_identities"]
        current_index = next(i for i, identity in enumerate(current_sources) if identity.get("table") == "SEP")
        momentum_index = next(i for i, identity in enumerate(momentum_sources) if identity.get("table") == "SEP")
        beta_index = next(i for i, identity in enumerate(beta_sources) if identity.get("table") == "SEP")
        if swap == "current_beta":
            current_sources[current_index], beta_sources[beta_index] = (
                beta_sources[beta_index],
                current_sources[current_index],
            )
        elif swap == "current_momentum":
            current_sources[current_index], momentum_sources[momentum_index] = (
                momentum_sources[momentum_index],
                current_sources[current_index],
            )
        else:
            momentum_sources[momentum_index], beta_sources[beta_index] = (
                beta_sources[beta_index],
                momentum_sources[momentum_index],
            )

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_accepts_safe_diagnostic_error_row(self):
        result = TickerResult(
            ticker="AAPL",
            type="stock",
            model="unavailable",
            signal="unknown",
            error="Valuation data is unavailable. Diagnostic ID: abc123def456.",
            diagnostic_id="abc123def456",
        ).to_dict()

        validate_valuation_result_dict(result)

    def test_etf_none_model_takes_precedence_over_requested_override(self):
        observed_at = datetime.now(UTC).isoformat()
        result = TickerResult(
            ticker="SPY",
            type="etf",
            model="none",
            currency="USD",
            statement_currency=None,
            price=100.0,
            signal="n/a",
            data_provenance={
                "provider": "yfinance",
                "ticker": "SPY",
                "denominations": {"price_currency": "USD", "statement_currency": None},
                "observations": {
                    "history": {
                        "source": "yfinance",
                        "retrieved_at": observed_at,
                        "as_of": observed_at,
                        "sha256": "a" * 64,
                    }
                },
            },
        ).to_dict()

        validate_valuation_result_dict(result, expected_model="ddm")

    def test_rejects_intrinsic_model_data_on_etf_even_with_requested_override(self):
        result = self._success_row(
            ticker="SPY",
            type="etf",
            model="none",
            statement_currency=None,
            annual_dividend=5.0,
            fcfe=None,
            net_income=None,
        )
        result["data_provenance"]["ticker"] = "SPY"
        result["data_provenance"]["denominations"]["statement_currency"] = None

        with pytest.raises(ValueError, match="intrinsic-model evidence"):
            validate_valuation_result_dict(result, expected_model="ddm")

    def test_rejects_raw_error_text_even_with_diagnostic_id(self):
        synthetic_path = "/Users/" + "example/private/provider.json"
        result = TickerResult(
            ticker="AAPL",
            type="stock",
            model="unavailable",
            error=f"{synthetic_path} failed. Diagnostic ID: abc123def456.",
            diagnostic_id="abc123def456",
        ).to_dict()

        with pytest.raises(ValueError, match="unsafe error row"):
            validate_valuation_result_dict(result)

    def test_rejects_error_row_that_retains_fair_value(self):
        result = TickerResult(
            ticker="O",
            type="reit",
            model="ddm",
            signal="unknown",
            price=100.0,
            fair_value=125.0,
            price_to_fair_value=0.8,
            error="REIT valuation data is unavailable. Diagnostic ID: abc123def456.",
            diagnostic_id="abc123def456",
        ).to_dict()

        with pytest.raises(ValueError, match="unsafe error row"):
            validate_valuation_result_dict(result)

    def test_rejects_cross_ticker_sharadar_provenance(self):
        observed_at = datetime.now(UTC).isoformat()
        result = TickerResult(
            ticker="AAPL",
            type="stock",
            currency="USD",
            price=100.0,
            fair_value=125.0,
            price_to_fair_value=0.8,
            signal="undervalued",
            model="fcfe",
            beta=1.0,
            cost_of_equity=0.09,
            fcfe=1_000_000.0,
            net_income=1_200_000.0,
            data_provenance={
                "provider": "sharadar",
                "ticker": "AAPL",
                "observations": {
                    "history": {
                        "source": "sharadar",
                        "retrieved_at": observed_at,
                        "as_of": observed_at,
                        "sha256": "a" * 64,
                    }
                },
                "source_observations": [
                    {
                        "source": "SHARADAR/SEP",
                        "identity": {
                            "provider": "sharadar",
                            "table": "SEP",
                            "ticker": "MSFT",
                        },
                        "source_fetched_at": observed_at,
                        "sha256": "b" * 64,
                    }
                ],
            },
        ).to_dict()

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_rejects_embedded_sa_alias_sharadar_provenance(self):
        observed_at = datetime.now(UTC).isoformat()
        result = self._success_row()
        result["ticker"] = "BRK.SA.B"
        result["data_provenance"] = {
            "provider": "sharadar",
            "ticker": "BRK.SA.B",
            "observations": {
                "history": {
                    "source": "sharadar",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": "a" * 64,
                }
            },
            "source_observations": [
                {
                    "source": "SHARADAR/SEP",
                    "identity": {"provider": "sharadar", "table": "SEP", "ticker": "BRK.B"},
                    "source_fetched_at": observed_at,
                    "sha256": "b" * 64,
                }
            ],
        }

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_rejects_future_observation_as_of(self):
        result = self._success_row()
        result["data_provenance"]["observations"]["history"]["as_of"] = (
            datetime.now(UTC) + timedelta(days=1)
        ).isoformat()

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_rejects_current_price_after_seven_day_rollover(self):
        result = self._success_row()
        result["data_provenance"]["observations"]["history"]["as_of"] = (
            datetime.now(UTC) - timedelta(days=7, hours=1)
        ).isoformat()

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_accepts_unavailable_optional_dividends_but_not_required_model_input(self):
        result = self._success_row()
        unavailable = {
            "source": "yfinance",
            "retrieved_at": datetime.now(UTC).isoformat(),
            "as_of": None,
            "sha256": "e" * 64,
            "rows": 0,
            "status": "unavailable",
        }
        result["data_provenance"]["observations"]["dividends"] = unavailable

        validate_valuation_result_dict(result)

        result["data_provenance"]["observations"]["cashflow"] = unavailable
        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    @pytest.mark.parametrize("field", ["beta", "fcfe_shares", "net_income"])
    def test_rejects_successful_fcfe_row_missing_required_model_input(self, field):
        result = self._success_row(**{field: None})

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    @pytest.mark.parametrize(
        ("field", "value"),
        [("fcfe", 8.0), ("fcfe_growth", 0.03), ("fcfe_shares", 2.0), ("fair_value", 200.0)],
    )
    def test_rejects_fcfe_value_mutations_even_when_display_identity_is_rebound(self, field, value):
        result = self._success_row()
        result[field] = value
        if field == "fair_value":
            result["price_to_fair_value"] = 0.5
            result["signal"] = "undervalued"

        with pytest.raises(ValueError, match="fcfe value inconsistent"):
            validate_valuation_result_dict(result)

    def test_rejects_fcfe_scenario_mutation_even_when_ratio_is_rebound(self):
        result = self._success_row(fair_value_bear=90.0, pfv_bear=1.111)

        with pytest.raises(ValueError, match="bear scenario"):
            validate_valuation_result_dict(result)

    @pytest.mark.parametrize(
        ("field", "value"),
        [("annual_dividend", 9.0), ("dividend_growth", 0.04), ("cost_of_equity", 0.1)],
    )
    def test_rejects_ddm_input_mutation_bound_to_stale_fair_value(self, field, value):
        result = self._ddm_success_row(**{field: value})

        with pytest.raises(ValueError, match="ddm value inconsistent"):
            validate_valuation_result_dict(result, expected_model="ddm")

    def test_rejects_ddm_fair_value_and_scenario_mutations_with_rebound_ratios(self):
        result = self._ddm_success_row(
            fair_value=100.0,
            price_to_fair_value=1.0,
            signal="fair",
            fair_value_bear=90.0,
            pfv_bear=1.111,
        )

        with pytest.raises(ValueError, match="ddm value inconsistent"):
            validate_valuation_result_dict(result, expected_model="ddm")

    def test_rejects_successful_ddm_row_missing_required_model_inputs(self):
        result = self._success_row(
            type="fii",
            ticker="HGLG11.SA",
            model="ddm",
            beta=None,
            cost_of_equity=None,
            annual_dividend=None,
        )
        result["data_provenance"]["ticker"] = "HGLG11.SA"

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_b3_ddm_row_requires_affirmative_provider_asset_identity(self):
        result = self._success_row(
            ticker="HGLG11.SA",
            type="fii",
            model="ddm",
            price=100.0,
            fair_value=120.0,
            price_to_fair_value=0.833,
            signal="undervalued",
            beta=1.0,
            cost_of_equity=0.12,
            annual_dividend=8.0,
            dividend_growth=None,
            fair_value_bear=110.53,
            pfv_bear=0.905,
            fair_value_bull=131.25,
            pfv_bull=0.762,
            fcfe=None,
            fcfe_growth=None,
            fcfe_shares=None,
            net_income=None,
        )
        result["data_provenance"]["ticker"] = "HGLG11.SA"
        result["data_provenance"]["observations"] = {
            "history": result["data_provenance"]["observations"]["history"],
            "dividends": result["data_provenance"]["observations"]["cashflow"],
        }
        result["data_provenance"]["asset_identity"] = {
            "schema_version": 1,
            "quote_type": "EQUITY",
            "sector": "real estate",
            "industry": "reit—diversified",
        }

        validate_valuation_result_dict(result)

        result["data_provenance"]["asset_identity"]["industry"] = "banks—diversified"
        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_rejects_successful_excess_return_row_missing_required_model_inputs(self):
        result = self._success_row(
            type="financial",
            model="excess_return",
            beta=1.0,
            cost_of_equity=0.09,
            book_value_per_share=50.0,
            normalized_roe=None,
            retention_ratio=0.5,
            roe=0.12,
            excess_return_spread=0.03,
        )

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result)

    def test_rejects_excess_return_row_with_non_positive_projected_book_value(self):
        result = self._success_row(
            type="financial",
            model="excess_return",
            beta=1.0,
            cost_of_equity=0.1,
            book_value_per_share=50.0,
            normalized_roe=-2.0,
            retention_ratio=1.0,
            roe=0.01,
            excess_return_spread=-2.1,
            fcfe=None,
            net_income=None,
        )

        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result, projection_years=5)

    def test_rejects_excess_return_value_inconsistent_with_published_inputs(self):
        result = self._success_row(
            type="financial",
            model="excess_return",
            price=50.0,
            fair_value=50.0,
            price_to_fair_value=1.0,
            signal="fair",
            beta=1.0,
            cost_of_equity=0.09,
            book_value_per_share=50.0,
            normalized_roe=0.09,
            retention_ratio=0.5,
            roe=0.09,
            excess_return_spread=0.0,
            fcfe=None,
            fcfe_growth=None,
            fcfe_shares=None,
            net_income=None,
            fair_value_bear=None,
            pfv_bear=None,
            fair_value_bull=None,
            pfv_bull=None,
        )

        validate_valuation_result_dict(result, projection_years=5)

        result["fair_value"] = 60.0
        result["price_to_fair_value"] = 0.833
        result["signal"] = "undervalued"
        with pytest.raises(ValueError, match="inconsistent with published inputs"):
            validate_valuation_result_dict(result, projection_years=5)

    def test_rejects_excess_return_spread_inconsistent_with_published_inputs(self):
        result = self._success_row(
            type="financial",
            model="excess_return",
            price=50.0,
            fair_value=50.0,
            price_to_fair_value=1.0,
            signal="fair",
            beta=1.0,
            cost_of_equity=0.09,
            book_value_per_share=50.0,
            normalized_roe=0.09,
            retention_ratio=0.5,
            roe=0.09,
            excess_return_spread=0.0,
            fcfe=None,
            fcfe_growth=None,
            fcfe_shares=None,
            net_income=None,
            fair_value_bear=None,
            pfv_bear=None,
            fair_value_bull=None,
            pfv_bull=None,
        )

        validate_valuation_result_dict(result, projection_years=5)

        result["excess_return_spread"] = 0.91
        with pytest.raises(ValueError, match="malformed success row"):
            validate_valuation_result_dict(result, projection_years=5)

    def test_signal_is_bound_to_exact_request_thresholds(self):
        result = self._success_row(signal="overvalued")

        validate_valuation_result_dict(
            result,
            undervalued_threshold=0.5,
            overvalued_threshold=0.8,
        )
        with pytest.raises(ValueError, match="signal inconsistent"):
            validate_valuation_result_dict(
                result,
                undervalued_threshold=0.85,
                overvalued_threshold=1.15,
            )

    @pytest.mark.parametrize(
        ("fair_value", "price_to_fair_value", "signal"),
        [
            (None, 1.0, "fair"),
            (None, None, "undervalued"),
            (100.0, None, "n/a"),
        ],
    )
    def test_rejects_inconsistent_unavailable_valuation_shape(self, fair_value, price_to_fair_value, signal):
        result = self._success_row(
            fair_value=fair_value,
            price_to_fair_value=price_to_fair_value,
            signal=signal,
        )

        with pytest.raises(ValueError, match="inconsistent"):
            validate_valuation_result_dict(result)

    def test_rejects_a_ratio_mutation_that_crosses_the_signal_threshold(self):
        result = self._success_row(
            fair_value=117.65,
            price_to_fair_value=0.841,
            signal="undervalued",
        )

        with pytest.raises(ValueError, match="fcfe value inconsistent"):
            validate_valuation_result_dict(result, undervalued_threshold=0.85)

    def test_rejects_a_one_unit_scenario_ratio_mutation(self):
        result = self._success_row(
            fair_value=100.0,
            price_to_fair_value=1.0,
            fair_value_bear=80.0,
            pfv_bear=1.249,
            fair_value_bull=125.0,
            pfv_bull=0.8,
        )

        with pytest.raises(ValueError, match="bear scenario"):
            validate_valuation_result_dict(result)

    def test_rejects_impossible_scenario_ranges(self):
        result = self._success_row(
            fair_value_bear=-999.0,
            pfv_bear=-10.0,
            fair_value_bull=1.0,
            pfv_bull=999.0,
        )

        with pytest.raises(ValueError, match="scenario"):
            validate_valuation_result_dict(result)

    def test_rejects_scenarios_when_the_request_disabled_them(self):
        result = self._success_row(
            fair_value_bear=80.0,
            pfv_bear=1.25,
            fair_value_bull=125.0,
            pfv_bull=0.8,
        )

        with pytest.raises(ValueError, match="disabled request"):
            validate_valuation_result_dict(result, scenarios_enabled=False)

    def test_rejects_fabricated_pe_history(self):
        result = self._success_row(
            pe_ratio=100.0,
            pe_history={
                "values": [],
                "p25": -100.0,
                "median": 999.0,
                "p75": -500.0,
                "current": 100.0,
                "current_percentile": 42.0,
            },
        )

        with pytest.raises(ValueError, match="P/E history"):
            validate_valuation_result_dict(result)

    def test_accepts_recomputed_pe_history_semantics(self):
        result = self._success_row(
            pe_ratio=20.0,
            pe_history={
                "values": [10.0, 20.0, 30.0],
                "p25": 15.0,
                "median": 20.0,
                "p75": 25.0,
                "current": 20.0,
                "current_percentile": 0.5,
            },
        )

        validate_valuation_result_dict(result)

    @pytest.mark.parametrize(
        ("field", "value"),
        [("p25", 15.01), ("current_percentile", 0.51)],
    )
    def test_rejects_adjacent_hundredth_pe_history_mutations(self, field, value):
        result = self._success_row(
            pe_ratio=20.0,
            pe_history={
                "values": [10.0, 20.0, 30.0],
                "p25": 15.0,
                "median": 20.0,
                "p75": 25.0,
                "current": 20.0,
                "current_percentile": 0.5,
            },
        )
        result["pe_history"][field] = value

        with pytest.raises(ValueError, match="P/E history"):
            validate_valuation_result_dict(result)

    def test_rejects_non_string_success_name(self):
        result = self._success_row(name={"provider": "object"})

        with pytest.raises(ValueError, match="malformed result row"):
            validate_valuation_result_dict(result)


@pytest.fixture
def synthetic_financials():
    dates = pd.to_datetime(["2024-12-31", "2023-12-31", "2022-12-31"])

    income_stmt = pd.DataFrame(
        {"Net Income": [1_000_000, 900_000, 800_000]},
        index=dates,
    ).T

    balance_sheet = pd.DataFrame(
        {
            "Stockholders Equity": [5_000_000, 4_500_000, 4_000_000],
            "Total Current Assets": [2_000_000, 1_800_000, 1_600_000],
            "Total Current Liabilities": [1_000_000, 900_000, 800_000],
        },
        index=dates,
    ).T

    cash_flow = pd.DataFrame(
        {
            "Depreciation And Amortization": [200_000, 180_000, 160_000],
            "Capital Expenditure": [-300_000, -250_000, -220_000],
            "Change In Working Capital": [50_000, 40_000, 30_000],
            "Net Short Term Debt Issuance": [0, 0, 0],
            "Net Long Term Debt Issuance": [100_000, 80_000, 60_000],
            "Cash Dividends Paid": [-200_000, -180_000, -160_000],
        },
        index=dates,
    ).T

    return income_stmt, balance_sheet, cash_flow


class TestFCFE:
    def test_fcfe_calculation(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        fcfe, ni, dep, capex, dwc, nd = calculate_fcfe(income, bs, cf)

        assert ni == 1_000_000
        assert dep == 200_000
        assert capex == -300_000
        assert dwc == 50_000
        assert nd == 100_000
        assert fcfe == 1_050_000

    def test_reported_zero_delta_wc_does_not_use_balance_sheet_fallback(self):
        dates = pd.to_datetime(["2024-12-31", "2023-12-31"])
        income = pd.DataFrame({"Net Income": [100.0, 90.0]}, index=dates).T
        bs = pd.DataFrame(
            {
                "Total Current Assets": [300.0, 200.0],
                "Total Current Liabilities": [100.0, 100.0],
            },
            index=dates,
        ).T
        cf = pd.DataFrame(
            {
                "Depreciation And Amortization": [10.0, 10.0],
                "Capital Expenditure": [-20.0, -20.0],
                "Change In Working Capital": [0.0, 5.0],
                "Net Short Term Debt Issuance": [0.0, 0.0],
                "Net Long Term Debt Issuance": [0.0, 0.0],
            },
            index=dates,
        ).T

        fcfe, _ni, _dep, _capex, dwc, _nd = calculate_fcfe(income, bs, cf)

        assert dwc == 0.0
        assert fcfe == pytest.approx(90.0)

    def test_balance_sheet_wc_fallback_uses_observed_zero_asset_balance(self):
        dates = pd.to_datetime(["2024-12-31", "2023-12-31"])
        income = pd.DataFrame({"Net Income": [100.0, 90.0]}, index=dates).T
        bs = pd.DataFrame(
            {
                "Current Assets": [0.0, 200.0],
                "Current Liabilities": [50.0, 100.0],
            },
            index=dates,
        ).T
        cf = pd.DataFrame(
            {
                "Depreciation And Amortization": [10.0, 10.0],
                "Capital Expenditure": [-20.0, -20.0],
                "Net Short Term Debt Issuance": [0.0, 0.0],
                "Net Long Term Debt Issuance": [0.0, 0.0],
            },
            index=dates,
        ).T

        fcfe, _ni, _dep, _capex, dwc, _nd = calculate_fcfe(income, bs, cf)

        assert dwc == pytest.approx(150.0)
        assert fcfe == pytest.approx(240.0)

    def test_missing_required_fcfe_cell_fails_closed(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        cf.loc["Capital Expenditure", cf.columns[0]] = float("nan")

        with pytest.raises(ProviderDataUnavailable, match="Capital Expenditure"):
            calculate_fcfe(income, bs, cf)

    def test_misaligned_statement_periods_fail_closed(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        cf = cf.drop(index="Change In Working Capital")
        bs.columns = pd.to_datetime(["2023-12-31", "2022-12-31", "2021-12-31"])

        with pytest.raises(ProviderDataUnavailable, match="misaligned fiscal periods"):
            calculate_fcfe(income, bs, cf)

    def test_common_shareholder_net_income_zero_is_real_data(self):
        dates = pd.to_datetime(["2024-12-31"])
        income = pd.DataFrame(
            {
                "Net Income": [100.0],
                "Net Income Common Stockholders": [0.0],
            },
            index=dates,
        ).T
        bs = pd.DataFrame({"Stockholders Equity": [500.0]}, index=dates).T
        cf = pd.DataFrame(
            {
                "Depreciation And Amortization": [0.0],
                "Capital Expenditure": [0.0],
                "Change In Working Capital": [0.0],
                "Net Short Term Debt Issuance": [0.0],
                "Net Long Term Debt Issuance": [0.0],
            },
            index=dates,
        ).T

        fcfe, net_income, *_ = calculate_fcfe(income, bs, cf)

        assert net_income == 0.0
        assert fcfe == 0.0


class TestProviderObservationPeriods:
    def test_future_statement_period_fails_closed(self):
        frame = pd.DataFrame(
            [[1.0, 2.0]],
            columns=pd.to_datetime(["2099-12-31", "2098-12-31"]),
        )

        with pytest.raises(FinancialPeriodError, match="future fiscal period"):
            statement_periods(frame, "income")

    @pytest.mark.parametrize(
        "dates",
        [
            ["2024-01-01", "2023-12-31"],
            ["2024-12-31", "2023-11-30"],
        ],
    )
    def test_annual_period_validation_rejects_nonannual_elapsed_windows(self, dates):
        frame = pd.DataFrame([[2.0, 1.0]], columns=pd.to_datetime(dates))

        with pytest.raises(FinancialPeriodError, match="non-consecutive fiscal periods"):
            require_aligned_annual_periods({"income": frame}, 2)

        assert aligned_annual_prefix_length({"income": frame}, maximum=2) == 1

    @pytest.mark.parametrize(
        "dates",
        [
            ["2023-12-31", "2023-01-01"],
            ["2024-01-07", "2023-01-01"],
            ["2024-12-31", "2023-12-31"],
        ],
    )
    def test_annual_period_validation_accepts_civil_and_52_53_week_windows(self, dates):
        frame = pd.DataFrame([[2.0, 1.0]], columns=pd.to_datetime(dates))

        require_aligned_annual_periods({"income": frame}, 2)

        assert aligned_annual_prefix_length({"income": frame}, maximum=2) == 2

    def test_statement_periods_preserve_provider_wall_calendar_dates(self):
        columns = pd.DatetimeIndex(
            ["2024-01-01 00:30", "2023-01-01 00:30"],
            tz="Pacific/Kiritimati",
        )
        frame = pd.DataFrame([[2.0, 1.0]], columns=columns)

        periods = statement_periods(frame, "income")

        assert periods == [pd.Timestamp("2024-01-01"), pd.Timestamp("2023-01-01")]

    def test_small_future_current_price_skew_fails_closed(self):
        future = pd.Timestamp.now(tz=UTC) + pd.Timedelta(minutes=4)

        with pytest.raises(ProviderDataUnavailable, match="future"):
            _latest_positive_close(pd.DataFrame({"Close": [100.0]}, index=[future]))

    @pytest.mark.parametrize("malformation", ["out_of_order", "stale"])
    def test_current_price_rejects_untrustworthy_observation_time(self, malformation):
        now = pd.Timestamp.now(tz=UTC)
        if malformation == "stale":
            index = pd.DatetimeIndex([now - pd.Timedelta(days=8)])
            values = [100.0]
        else:
            index = pd.DatetimeIndex([now, now - pd.Timedelta(days=1)])
            values = [999.0, 10.0]

        with pytest.raises(ProviderDataUnavailable):
            _latest_positive_close(pd.DataFrame({"Close": values}, index=index))


class TestDamodaranDownloads:
    def test_download_cached_uses_default_tls_verification(self, tmp_path):
        calls = []

        class Resp:
            content = b"xlsx"

            def raise_for_status(self):
                return None

        def fake_get(*args, **kwargs):
            calls.append(kwargs)
            return Resp()

        with patch("server.features.stock_selection.valuation.requests.get", fake_get):
            _download_cached("https://example.test/file.xlsx", str(tmp_path / "file.xlsx"), max_age_hours=0)

        assert calls
        assert "verify" not in calls[0]

    def test_fetch_us_erp_rejects_fuzzy_implied_columns(self, tmp_path):
        path = tmp_path / "erp.xlsx"
        pd.DataFrame({"Implied inflation": [0.123]}).to_excel(path, index=False)

        with (
            patch("server.features.stock_selection.valuation._download_cached", return_value=str(path)),
            pytest.raises(ValueError, match="missing exact ERP column"),
        ):
            fetch_us_erp(str(tmp_path))

    def test_fetch_us_erp_parses_exact_column(self, tmp_path):
        path = tmp_path / "erp.xlsx"
        pd.DataFrame({"ERP (T12m)": [0.055]}).to_excel(path, index=False)

        with patch("server.features.stock_selection.valuation._download_cached", return_value=str(path)):
            assert fetch_us_erp(str(tmp_path)) == pytest.approx(0.055)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_us_risk_free_rate_rejects_stale_or_future_observations(self, ticker_cls):
        ticker = MagicMock()
        ticker_cls.return_value = ticker
        stale = pd.Timestamp.now(tz=UTC) - pd.Timedelta(days=8)
        ticker.history.return_value = pd.DataFrame({"Close": [4.2]}, index=[stale])
        with pytest.raises(ProviderDataUnavailable, match="stale"):
            fetch_us_risk_free_rate()

        future = pd.Timestamp.now(tz=UTC) + pd.Timedelta(hours=1)
        ticker.history.return_value = pd.DataFrame({"Close": [4.2]}, index=[future])
        with pytest.raises(ProviderDataUnavailable, match="future"):
            fetch_us_risk_free_rate()

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_us_risk_free_rate_binds_value_timestamp_and_digest(self, ticker_cls):
        observed = pd.Timestamp.now(tz=UTC) - pd.Timedelta(hours=1)
        ticker_cls.return_value.history.return_value = pd.DataFrame({"Close": [4.2]}, index=[observed])

        rate = fetch_us_risk_free_rate()

        assert rate == pytest.approx(0.042)
        assert rate.observation_as_of == observed.isoformat()
        assert len(rate.sha256) == 64
        assert datetime.fromisoformat(rate.source_fetched_at).tzinfo is not None

    def test_market_freshness_uses_oldest_required_artifact_acquisition(self, tmp_path):
        cache = tmp_path / "cache" / "damodaran"
        cache.mkdir(parents=True)
        erp_path = cache / "erp_by_month.xlsx"
        crp_path = cache / "country_premiums.xlsx"
        erp_path.write_bytes(b"erp")
        crp_path.write_bytes(b"crp")
        old_time = int(time.time()) - 2 * 60 * 60
        os.utime(erp_path, (old_time, old_time))
        os.utime(crp_path, (old_time + 60, old_time + 60))

        with (
            patch("server.features.stock_selection.valuation.fetch_us_risk_free_rate", return_value=0.04),
            patch("server.features.stock_selection.valuation.fetch_us_erp", return_value=0.05),
            patch("server.features.stock_selection.valuation.fetch_br_country_risk", return_value=0.03),
            patch("server.features.stock_selection.valuation.fetch_br_risk_free_rate", return_value=0.1),
        ):
            market = fetch_market_data(str(tmp_path), require_brazil=True)

        expected = datetime.fromtimestamp(old_time, tz=UTC).isoformat(timespec="seconds")
        assert market.fetched_at == expected
        assert market.provenance["us_erp"]["source_fetched_at"] == expected
        assert market.provenance["us_erp"]["retrieved_at"] > expected
        assert market.provenance["us_erp"]["sha256"] == hashlib.sha256(b"erp").hexdigest()
        assert market.provenance["br_country_risk"]["sha256"] == hashlib.sha256(b"crp").hexdigest()

    def test_market_freshness_includes_treasury_acquisition(self, tmp_path):
        treasury_at = (datetime.now(UTC) - timedelta(hours=3)).isoformat(timespec="seconds")
        erp_at = (datetime.now(UTC) - timedelta(hours=2)).isoformat(timespec="seconds")
        crp_at = (datetime.now(UTC) - timedelta(hours=1)).isoformat(timespec="seconds")
        with (
            patch(
                "server.features.stock_selection.valuation.fetch_us_risk_free_rate",
                return_value=SourcedFloat(
                    0.04,
                    source_fetched_at=treasury_at,
                    sha256="a" * 64,
                    observation_as_of=treasury_at,
                ),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_us_erp",
                return_value=SourcedFloat(0.05, source_fetched_at=erp_at, sha256="b" * 64),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_br_country_risk",
                return_value=SourcedFloat(0.03, source_fetched_at=crp_at, sha256="c" * 64),
            ),
            patch("server.features.stock_selection.valuation.fetch_br_risk_free_rate", return_value=0.1),
        ):
            market = fetch_market_data(str(tmp_path), require_brazil=True)

        assert market.fetched_at == treasury_at

    def test_market_retrieval_timestamps_follow_each_source_acquisition(self, tmp_path):
        acquired = [
            (datetime.now(UTC) - timedelta(minutes=4 - index)).isoformat(timespec="seconds") for index in range(4)
        ]
        with (
            patch(
                "server.features.stock_selection.valuation.fetch_us_risk_free_rate",
                return_value=SourcedFloat(
                    0.04,
                    source_fetched_at=acquired[0],
                    sha256="a" * 64,
                    observation_as_of=acquired[0],
                ),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_us_erp",
                return_value=SourcedFloat(0.05, source_fetched_at=acquired[1], sha256="b" * 64),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_br_country_risk",
                return_value=SourcedFloat(0.03, source_fetched_at=acquired[2], sha256="c" * 64),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_br_risk_free_rate",
                return_value=SourcedFloat(0.10, source_fetched_at=acquired[3], sha256="d" * 64),
            ),
        ):
            market = fetch_market_data(str(tmp_path), require_brazil=True)

        for entry in market.provenance.values():
            assert entry["status"] == "observed"
            assert datetime.fromisoformat(entry["source_fetched_at"]) <= datetime.fromisoformat(entry["retrieved_at"])

    def test_market_observation_rejects_retrieval_before_source_acquisition(self):
        source_fetched_at = datetime.now(UTC).isoformat(timespec="seconds")
        retrieved_at = (datetime.now(UTC) - timedelta(minutes=1)).isoformat(timespec="seconds")

        assert not _valid_market_observation(
            {
                "status": "observed",
                "source": "synthetic:test",
                "retrieved_at": retrieved_at,
                "source_fetched_at": source_fetched_at,
                "sha256": "a" * 64,
            }
        )

    def test_optional_selic_failure_publishes_bounded_reason_without_exception_text(self, tmp_path):
        observed_at = (datetime.now(UTC) - timedelta(hours=1)).isoformat(timespec="seconds")
        secret_shaped_error = "token=secret-value credential_path=private-config-file url=https://user:pass@test"
        with (
            patch(
                "server.features.stock_selection.valuation.fetch_us_risk_free_rate",
                return_value=SourcedFloat(
                    0.04,
                    source_fetched_at=observed_at,
                    sha256="a" * 64,
                    observation_as_of=observed_at,
                ),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_us_erp",
                return_value=SourcedFloat(0.05, source_fetched_at=observed_at, sha256="b" * 64),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_br_country_risk",
                return_value=SourcedFloat(0.03, source_fetched_at=observed_at, sha256="c" * 64),
            ),
            patch(
                "server.features.stock_selection.valuation.fetch_br_risk_free_rate",
                side_effect=ProviderDataUnavailable(secret_shaped_error),
            ),
        ):
            market = fetch_market_data(str(tmp_path), require_brazil=True)

        evidence = market.provenance["br_risk_free_rate"]
        assert evidence["reason"] == "provider_unavailable"
        assert secret_shaped_error not in repr(market)

    def test_capex_sign_enforced(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        cf.loc["Capital Expenditure"] = [300_000, 250_000, 220_000]
        _, _, _, capex, _, _ = calculate_fcfe(income, bs, cf)
        assert capex == -300_000


@pytest.fixture
def roic_financials():
    dates = pd.to_datetime(["2024-12-31", "2023-12-31"])

    income = pd.DataFrame(
        {
            "Net Income": [100_000_000, 90_000_000],
            "Operating Income": [130_000_000, 120_000_000],
            "Tax Provision": [30_000_000, 28_000_000],
            "Pretax Income": [120_000_000, 110_000_000],
        },
        index=dates,
    ).T

    balance_sheet = pd.DataFrame(
        {
            "Stockholders Equity": [4_000_000, 4_000_000],
            "Total Debt": [100_000_000, 95_000_000],
            "Cash Cash Equivalents And Short Term Investments": [
                30_000_000,
                28_000_000,
            ],
            "Total Current Assets": [50_000_000, 45_000_000],
            "Total Current Liabilities": [25_000_000, 22_000_000],
        },
        index=dates,
    ).T

    cash_flow = pd.DataFrame(
        {
            "Depreciation And Amortization": [5_000_000, 4_000_000],
            "Capital Expenditure": [-8_000_000, -7_000_000],
            "Change In Working Capital": [0, 0],
            "Net Short Term Debt Issuance": [0, 0],
            "Net Long Term Debt Issuance": [0, 0],
            "Cash Dividends Paid": [-15_000_000, -14_000_000],
        },
        index=dates,
    ).T

    return income, balance_sheet, cash_flow


class TestROIC:
    def test_roic_calculation(self, roic_financials):
        income, bs, _ = roic_financials
        roic, invested_capital = calculate_roic(income, bs)

        assert roic is not None
        assert invested_capital is not None
        assert invested_capital > 0
        assert roic > 0
        assert roic > 0.5

    def test_roic_missing_data(self):
        dates = pd.to_datetime(["2024-12-31"])
        income = pd.DataFrame({"Net Income": [100_000]}, index=dates).T
        bs = pd.DataFrame({"Stockholders Equity": [50_000]}, index=dates).T
        roic, ic = calculate_roic(income, bs)
        assert roic is None

    def test_roic_missing_tax_data_is_unavailable(self, roic_financials):
        income, bs, _ = roic_financials
        income = income.drop(index="Tax Provision")

        assert calculate_roic(income, bs) == (None, None)

    def test_roic_uses_observed_tax_rate_without_clamping(self, roic_financials):
        income, bs, _ = roic_financials
        income.loc["Tax Provision", income.columns[0]] = 96_000_000

        roic, invested_capital = calculate_roic(income, bs)

        assert invested_capital == pytest.approx(72_500_000)
        assert roic == pytest.approx((130_000_000 * (1 - 0.8)) / 72_500_000)

    def test_roic_negative_operating_income_with_missing_tax_data_is_unavailable(self):
        dates = pd.to_datetime(["2024-12-31"])
        income = pd.DataFrame(
            {
                "Net Income": [-50_000],
                "Operating Income": [-30_000],
            },
            index=dates,
        ).T
        bs = pd.DataFrame(
            {
                "Stockholders Equity": [500_000],
                "Total Debt": [200_000],
            },
            index=dates,
        ).T
        roic, ic = calculate_roic(income, bs)
        assert roic is None

    def test_roic_preserves_observed_negative_operating_return(self):
        dates = pd.to_datetime(["2024-12-31", "2023-12-31"])
        income = pd.DataFrame(
            {
                "Operating Income": [-80_000, -70_000],
                "Pretax Income": [100_000, 90_000],
                "Tax Provision": [20_000, 18_000],
            },
            index=dates,
        ).T
        bs = pd.DataFrame(
            {
                "Stockholders Equity": [700_000, 650_000],
                "Total Debt": [400_000, 350_000],
                "Cash Cash Equivalents And Short Term Investments": [200_000, 200_000],
            },
            index=dates,
        ).T

        roic, invested_capital = calculate_roic(income, bs)

        assert invested_capital == pytest.approx(850_000)
        assert roic == pytest.approx(-64_000 / 850_000)

    @pytest.mark.parametrize("missing_row", ["Total Debt", "Cash Cash Equivalents And Short Term Investments"])
    def test_roic_never_invents_missing_invested_capital_inputs(self, roic_financials, missing_row):
        income, bs, _ = roic_financials
        bs = bs.drop(index=missing_row)

        roic, invested_capital = calculate_roic(income, bs)

        assert roic is None
        assert invested_capital is None

    def test_roic_rejects_misaligned_statement_periods(self, roic_financials):
        income, bs, _ = roic_financials
        bs.columns = pd.to_datetime(["2023-12-31", "2022-12-31"])

        assert calculate_roic(income, bs) == (None, None)

    @pytest.mark.parametrize("column_index", [0, 1])
    def test_roic_requires_every_capital_period_used_by_average(self, roic_financials, column_index):
        income, bs, _ = roic_financials
        bs.loc["Total Debt", bs.columns[column_index]] = np.nan

        assert calculate_roic(income, bs) == (None, None)


def test_earnings_growth_uses_elapsed_fiscal_years():
    ticker = MagicMock()
    ticker.financials = pd.DataFrame(
        {
            pd.Timestamp("2024-12-31"): {"Net Income": 200.0},
            pd.Timestamp("2020-12-31"): {"Net Income": 100.0},
        }
    )

    elapsed_years = (pd.Timestamp("2024-12-31") - pd.Timestamp("2020-12-31")).days / 365.2425
    assert calculate_earnings_growth(ticker) == pytest.approx((2.0 ** (1 / elapsed_years)) - 1)


@pytest.mark.parametrize("older", ["2023-12-31", "2022-11-30"])
def test_earnings_growth_rejects_nonannual_elapsed_windows(older):
    ticker = MagicMock()
    ticker.financials = pd.DataFrame(
        {
            pd.Timestamp("2024-01-01"): {"Net Income": 200.0},
            pd.Timestamp(older): {"Net Income": 100.0},
        }
    )

    assert calculate_earnings_growth(ticker) is None


class TestGrowthParams:
    def test_rejects_nonconsecutive_equity_period_used_by_average(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        bs.columns = pd.to_datetime(["2024-12-31", "2022-12-31", "2021-12-31"])

        with pytest.raises(ProviderDataUnavailable, match="non-consecutive fiscal periods"):
            calculate_growth_params(income, bs, cf)

    def test_retention_ratio_clamped(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        retention, roe, growth, divs, warns = calculate_growth_params(income, bs, cf)

        assert 0.0 <= retention <= 1.0
        assert retention == pytest.approx(0.8, abs=1e-12)

    def test_retention_when_dividends_exceed_income(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        cf.loc["Cash Dividends Paid"] = [-2_000_000, -1_800_000, -1_600_000]
        retention, _, _, _, _ = calculate_growth_params(income, bs, cf)
        assert retention == 0.0

    def test_growth_uses_common_shareholder_net_income(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        income.loc["Net Income Common Stockholders"] = [0.0, 0.0, 0.0]

        retention, roe, growth, _, warns = calculate_growth_params(income, bs, cf)

        assert retention == 0.0
        assert roe == 0.0
        assert growth == 0.0
        assert any("Net income" in w for w in warns)

    def test_roe_not_capped(self, roic_financials):
        income, bs, cf = roic_financials
        _, roe, _, _, _ = calculate_growth_params(income, bs, cf)
        assert roe > 1.0

    def test_roe_ignores_nonfinite_older_equity_observation(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        bs = bs.astype(float)
        current_equity = float(bs.loc["Stockholders Equity"].iloc[0])
        bs.loc["Stockholders Equity", bs.columns[1]] = float("inf")

        _retention, roe, growth, _dividends, _warnings = calculate_growth_params(income, bs, cf)

        assert roe == pytest.approx(1_000_000 / current_equity)
        assert np.isfinite(growth)

    def test_roic_always_preferred(self, roic_financials):
        income, bs, cf = roic_financials
        roic, _ = calculate_roic(income, bs)
        _, roe, growth, _, warns = calculate_growth_params(income, bs, cf, roic=roic)

        assert roe > 10.0
        assert growth < roe

    def test_negative_roic_is_preferred_to_positive_roe(self, synthetic_financials):
        income, bs, cf = synthetic_financials

        retention, roe, growth, _dividends, warnings = calculate_growth_params(
            income,
            bs,
            cf,
            roic=-0.08,
        )

        assert retention > 0
        assert roe > 0
        assert growth == pytest.approx(retention * -0.08)
        assert not any("ROIC unavailable" in warning for warning in warnings)

    def test_no_growth_cap(self):
        dates = pd.to_datetime(["2024-12-31", "2023-12-31"])
        income = pd.DataFrame({"Net Income": [1_000_000, 900_000]}, index=dates).T
        bs = pd.DataFrame({"Stockholders Equity": [1_200_000, 1_100_000]}, index=dates).T
        cf = pd.DataFrame(
            {
                "Cash Dividends Paid": [0, 0],
                "Depreciation And Amortization": [0, 0],
                "Capital Expenditure": [0, 0],
                "Change In Working Capital": [0, 0],
                "Net Short Term Debt Issuance": [0, 0],
                "Net Long Term Debt Issuance": [0, 0],
            },
            index=dates,
        ).T

        _, _, growth, _, warns = calculate_growth_params(income, bs, cf, roic=0.50)
        assert growth == pytest.approx(0.50, abs=1e-12)
        assert not any("capped" in w.lower() for w in warns)

    def test_roe_fallback_when_roic_unavailable(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        _, _, growth, _, warns = calculate_growth_params(income, bs, cf, roic=None)
        assert growth > 0
        assert any("ROIC unavailable" in w for w in warns)

    def test_earnings_cagr_crosscheck_warning(self, roic_financials):
        income, bs, cf = roic_financials
        roic, _ = calculate_roic(income, bs)
        _, _, growth, _, warns = calculate_growth_params(income, bs, cf, earnings_cagr=0.05, roic=roic)

        if growth > 0.10:
            assert any("earnings CAGR" in w for w in warns)

    def test_roe_with_positive_equity(self, synthetic_financials):
        income, bs, cf = synthetic_financials
        _, roe, _, _, _ = calculate_growth_params(income, bs, cf)
        avg_equity = (5_000_000 + 4_500_000) / 2
        expected_roe = 1_000_000 / avg_equity
        assert roe == pytest.approx(expected_roe, rel=0.01)


class TestDCF:
    def test_present_value_positive(self):
        pv = project_and_discount_fcfe(
            fcfe=1_000_000,
            growth_rate=0.10,
            cost_of_equity=0.12,
            perpetual_growth=0.02,
            years=5,
        )
        assert pv is not None
        assert pv > 0

    def test_terminal_value_guard(self):
        pv = project_and_discount_fcfe(
            fcfe=1_000_000,
            growth_rate=0.05,
            cost_of_equity=0.02,
            perpetual_growth=0.02,
            years=5,
        )
        assert pv is None

    def test_higher_growth_yields_higher_pv(self):
        pv_low = project_and_discount_fcfe(1_000_000, 0.05, 0.12, 0.02, 5)
        pv_high = project_and_discount_fcfe(1_000_000, 0.15, 0.12, 0.02, 5)
        assert pv_high > pv_low

    def test_single_year_no_fade(self):
        pv = project_and_discount_fcfe(
            fcfe=1_000_000,
            growth_rate=0.20,
            cost_of_equity=0.10,
            perpetual_growth=0.02,
            years=1,
        )
        assert pv is not None
        assert pv > 10_000_000


class TestScenariosFCFE:
    BASE_FCFE = 1_000_000
    BASE_GROWTH = 0.10
    BASE_COE = 0.12
    BASE_PERP = 0.02
    BASE_YEARS = 5

    def test_bull_higher_than_bear_normal_case(self):
        bear_pv, bull_pv = dcf_two_stage_scenarios(
            self.BASE_FCFE, self.BASE_GROWTH, self.BASE_COE, self.BASE_PERP, self.BASE_YEARS
        )
        assert bear_pv is not None and bull_pv is not None
        assert bull_pv > bear_pv

    def test_base_case_brackets_scenarios(self):
        base_pv = project_and_discount_fcfe(
            self.BASE_FCFE, self.BASE_GROWTH, self.BASE_COE, self.BASE_PERP, self.BASE_YEARS
        )
        bear_pv, bull_pv = dcf_two_stage_scenarios(
            self.BASE_FCFE, self.BASE_GROWTH, self.BASE_COE, self.BASE_PERP, self.BASE_YEARS
        )
        assert bear_pv < base_pv < bull_pv

    def test_bear_undefined_when_perpetual_above_bear_coe(self):
        bear_pv, bull_pv = dcf_two_stage_scenarios(self.BASE_FCFE, 0.05, 0.021, 0.02, 5)
        assert bear_pv is None
        assert bull_pv is None

    def test_perturbation_magnitudes(self):
        assert SCENARIO_GROWTH_DELTA == 0.25
        assert SCENARIO_COE_DELTA == 0.05
        assert SCENARIO_CAP_DELTA == 0.25

    @pytest.mark.parametrize("growth_rate", [-0.10, 0.02, 0.10])
    def test_growth_relative_to_terminal_preserves_causal_scenario_ordering(self, growth_rate):
        bear_pv, bull_pv = dcf_two_stage_scenarios(
            self.BASE_FCFE, growth_rate, self.BASE_COE, self.BASE_PERP, self.BASE_YEARS
        )
        base_pv = project_and_discount_fcfe(
            self.BASE_FCFE,
            growth_rate,
            self.BASE_COE,
            self.BASE_PERP,
            self.BASE_YEARS,
        )
        assert bear_pv is not None and bull_pv is not None
        assert bear_pv < base_pv < bull_pv

    def test_negative_cost_of_equity_preserves_causal_scenario_ordering(self):
        bear_pv, bull_pv = dcf_two_stage_scenarios(100.0, -0.10, -0.01, -0.05, 5)

        assert bear_pv is not None and bull_pv is not None
        assert bear_pv < bull_pv

    def test_cap_floor_at_one_year(self):
        bear_pv, bull_pv = dcf_two_stage_scenarios(self.BASE_FCFE, 0.05, self.BASE_COE, self.BASE_PERP, 1)
        assert bear_pv is not None
        assert bull_pv is not None

    def test_bull_cap_uses_ceil_not_bankers_rounding(self):
        _bear_pv, bull_pv = dcf_two_stage_scenarios(self.BASE_FCFE, 0.05, self.BASE_COE, self.BASE_PERP, 2)
        expected = project_and_discount_fcfe(
            self.BASE_FCFE,
            0.05 * (1 + SCENARIO_GROWTH_DELTA),
            self.BASE_COE * (1 - SCENARIO_COE_DELTA),
            self.BASE_PERP,
            3,
        )
        assert bull_pv == pytest.approx(expected)


class TestScenariosDDM:
    def test_bull_higher_than_bear(self):
        bear_pv, bull_pv = ddm_h_model_scenarios(annual_div=10.0, coe=0.12, g_long=0.03, g_short=0.08, years=5)
        assert bear_pv is not None and bull_pv is not None
        assert bull_pv > bear_pv

    def test_negative_cost_of_equity_preserves_causal_scenario_ordering(self):
        bear_pv, bull_pv = ddm_h_model_scenarios(
            annual_div=10.0,
            coe=-0.01,
            g_long=-0.05,
            g_short=None,
            years=10,
        )

        assert bear_pv is not None and bull_pv is not None
        assert bear_pv < bull_pv

    def test_undefined_when_bear_coe_below_g_long(self):
        bear_pv, bull_pv = ddm_h_model_scenarios(annual_div=10.0, coe=0.04, g_long=0.035, g_short=0.05, years=5)
        assert bull_pv is None

    def test_bull_cap_uses_ceil_not_bankers_rounding(self):
        _bear_pv, bull_pv = ddm_h_model_scenarios(annual_div=10.0, coe=0.12, g_long=0.03, g_short=0.08, years=2)
        expected, _ = _ddm_h_model(
            annual_div=10.0,
            coe=0.12 * (1 - SCENARIO_COE_DELTA),
            g_long=0.03,
            g_short=0.08 * (1 + SCENARIO_GROWTH_DELTA),
            projection_years=3,
        )
        assert bull_pv == pytest.approx(expected)

    def test_missing_short_growth_adds_no_scenario_h_premium(self):
        bear_pv, bull_pv = ddm_h_model_scenarios(
            annual_div=8.0,
            coe=0.10,
            g_long=0.02,
            g_short=None,
            years=5,
        )
        expected_bear, _ = _ddm_h_model(8.0, 0.10 * (1 + SCENARIO_COE_DELTA), 0.02, 0.02, 3)
        expected_bull, _ = _ddm_h_model(8.0, 0.10 * (1 - SCENARIO_COE_DELTA), 0.02, 0.02, 7)

        assert bear_pv == pytest.approx(expected_bear)
        assert bull_pv == pytest.approx(expected_bull)

    @pytest.mark.parametrize("short_growth", [-0.06, 0.02, 0.08])
    def test_short_growth_relative_to_terminal_preserves_causal_scenario_ordering(self, short_growth):
        base_pv, _ = _ddm_h_model(8.0, 0.10, 0.02, short_growth, 5)
        bear_pv, bull_pv = ddm_h_model_scenarios(8.0, 0.10, 0.02, short_growth, 5)

        assert bear_pv is not None and bull_pv is not None
        assert bear_pv < base_pv < bull_pv


class TestReverseDCF:
    @pytest.mark.parametrize("target_growth", [1.75, 5.0])
    def test_recovers_extreme_but_supported_growth(self, target_growth):
        coe = 0.12
        fcfe = 1_000_000
        market_cap = project_and_discount_fcfe(fcfe, target_growth, coe, 0.02, 5)

        implied = reverse_dcf(fcfe, coe, market_cap, 0.02, 5)

        assert implied is not None
        assert implied == pytest.approx(target_growth, abs=1e-6)

    def test_negative_fcfe_returns_none(self):
        result = reverse_dcf(-500_000, 0.12, 10_000_000, 0.02, 5)
        assert result is None

    def test_zero_market_cap_returns_none(self):
        result = reverse_dcf(1_000_000, 0.12, 0, 0.02, 5)
        assert result is None


class TestImpliedCoE:
    def test_convergence(self):
        growth = 0.10
        target_coe = 0.12
        fcfe = 1_000_000

        pv = project_and_discount_fcfe(fcfe, growth, target_coe, 0.02, 5)
        implied = reverse_dcf_coe(fcfe, growth, pv, 0.02, 5)

        assert implied is not None
        assert implied == pytest.approx(target_coe, abs=1e-6)

    def test_high_price_implies_low_coe(self):
        fcfe = 1_000_000
        growth = 0.10

        coe_high_price = reverse_dcf_coe(fcfe, growth, 50_000_000, 0.02, 5)
        coe_low_price = reverse_dcf_coe(fcfe, growth, 10_000_000, 0.02, 5)

        assert coe_high_price is not None
        assert coe_low_price is not None
        assert coe_high_price < coe_low_price

    def test_negative_fcfe_returns_none(self):
        result = reverse_dcf_coe(-500_000, 0.10, 10_000_000, 0.02, 5)
        assert result is None


class TestImpliedCAP:
    def test_convergence(self):
        growth = 0.15
        coe = 0.12
        fcfe = 1_000_000

        pv = project_and_discount_fcfe(fcfe, growth, coe, 0.02, 10)
        cap = reverse_dcf_cap(fcfe, growth, coe, pv, 0.02)

        assert cap is not None
        assert cap == 10

    def test_higher_price_implies_more_cap_years(self):
        fcfe = 1_000_000
        growth = 0.15
        coe = 0.12

        mc_low = project_and_discount_fcfe(fcfe, growth, coe, 0.02, 5)
        mc_high = project_and_discount_fcfe(fcfe, growth, coe, 0.02, 20)

        cap_high = reverse_dcf_cap(fcfe, growth, coe, mc_high, 0.02)
        cap_low = reverse_dcf_cap(fcfe, growth, coe, mc_low, 0.02)

        assert cap_high is not None
        assert cap_low is not None
        assert cap_high > cap_low

    def test_no_growth_advantage_returns_none(self):
        result = reverse_dcf_cap(1_000_000, 0.02, 0.12, 10_000_000, 0.02)
        assert result is None


class TestBRLDiscountRate:
    @pytest.mark.parametrize("title_rows", [0, 7])
    def test_country_risk_uses_labeled_crp_below_any_title_rows(self, tmp_path, title_rows):
        frame = pd.DataFrame(
            {
                "Country": ["Brazil"],
                "Adj. Default Spread": [0.0213],
                "Country Risk Premium": [0.0324],
            }
        )
        workbook = tmp_path / "country.xlsx"
        frame.to_excel(workbook, sheet_name="ERPs by country", index=False, startrow=title_rows)
        with patch("server.features.stock_selection.valuation._download_cached", return_value=str(workbook)):
            assert fetch_br_country_risk(str(tmp_path)) == pytest.approx(0.0324)

    def test_country_risk_rejects_missing_semantic_column(self, tmp_path):
        frame = pd.DataFrame({"Country": ["Brazil"], "Adj. Default Spread": [0.0213]})
        workbook = tmp_path / "country.xlsx"
        frame.to_excel(workbook, sheet_name="ERPs by country", index=False)
        with (
            patch("server.features.stock_selection.valuation._download_cached", return_value=str(workbook)),
            pytest.raises(ProviderDataUnavailable, match="Country Risk Premium"),
        ):
            fetch_br_country_risk(str(tmp_path))

    def test_fetch_br_risk_free_rate_success(self):
        mock_resp = MagicMock()
        mock_resp.json.return_value = [{"data": "20/02/2026", "valor": "13.25"}]
        mock_resp.raise_for_status = MagicMock()

        with patch("server.features.stock_selection.valuation.requests.get", return_value=mock_resp):
            rate = fetch_br_risk_free_rate()
        assert rate == pytest.approx(0.1325, abs=1e-6)

    def test_fetch_br_risk_free_rate_ignores_the_days_that_bcb_publishes_ahead(self):
        today = datetime.now(UTC).date()

        def bcb(url, *, params=None, timeout):
            until = datetime.strptime(params["dataFinal"], "%d/%m/%Y").date() if params else today + timedelta(days=27)
            response = MagicMock()
            response.json.return_value = [{"data": until.strftime("%d/%m/%Y"), "valor": "13.75"}]
            return response

        with patch("server.features.stock_selection.valuation.requests.get", side_effect=bcb):
            rate = fetch_br_risk_free_rate()

        assert rate == pytest.approx(0.1375, abs=1e-6)
        assert rate.observation_as_of == today.isoformat()

    def test_fetch_br_risk_free_rate_fallback(self):
        with (
            patch("server.features.stock_selection.valuation.requests.get", side_effect=Exception("timeout")),
            pytest.raises(ProviderDataUnavailable, match="BCB SELIC provider failed"),
        ):
            fetch_br_risk_free_rate(us_rfr=0.043, br_crp=0.035)


class TestReverseDCFCapInteger:
    def test_returns_none_when_non_convergent(self):
        result = reverse_dcf_cap(100, 0.15, 0.12, 1e18, 0.02)
        assert result is None


class TestReverseDCFConvergence:
    def test_reverse_dcf_returns_none_outside_bounds(self):
        result = reverse_dcf(1_000, 0.12, 1e18, 0.02, 5)
        assert result is None

    def test_reverse_dcf_coe_returns_none_outside_bounds(self):
        result = reverse_dcf_coe(1_000_000, 0.10, 1, 0.02, 5)
        assert result is None


class TestPartialYearCAGR:
    def test_sharadar_annual_aggregate_is_not_summed_as_cash_events(self):
        class AnnualFiscalTicker:
            dividend_observation_kind = "annual_fiscal"
            dividends = pd.Series(
                [1.0, 2.0],
                index=pd.to_datetime(["2024-12-31", "2025-12-31"]),
            )

        annual_div, cagr = calculate_dividend_metrics(AnnualFiscalTicker())

        assert annual_div == 2.0
        elapsed_years = 365 / 365.2425
        assert cagr == pytest.approx((2.0 ** (1 / elapsed_years)) - 1)

    def test_sharadar_dividend_cagr_accepts_52_week_periods_in_one_calendar_year(self):
        class AnnualFiscalTicker:
            dividend_observation_kind = "annual_fiscal"
            dividends = pd.Series(
                [1.0, 2.0],
                index=pd.to_datetime(["2023-01-01", "2023-12-31"]),
            )

        annual_div, cagr = calculate_dividend_metrics(AnnualFiscalTicker())

        assert annual_div == 2.0
        assert cagr == pytest.approx((2.0 ** (1 / (364 / 365.2425))) - 1)

    def test_sharadar_dividend_cagr_rejects_a_zero_fiscal_year_inside_the_window(self):
        class AnnualFiscalTicker:
            dividend_observation_kind = "annual_fiscal"
            dividends = pd.Series(
                [1.0, 0.0, 2.0, 2.0, 2.0],
                index=pd.to_datetime(["2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]),
            )

        annual_div, cagr = calculate_dividend_metrics(AnnualFiscalTicker())

        assert annual_div == 2.0
        assert cagr is None

    def test_sharadar_dividend_cagr_rejects_fiscal_year_gap(self):
        class AnnualFiscalTicker:
            dividend_observation_kind = "annual_fiscal"
            dividends = pd.Series(
                [1.0, 2.0],
                index=pd.to_datetime(["2023-12-31", "2025-12-31"]),
            )

        annual_div, cagr = calculate_dividend_metrics(AnnualFiscalTicker())

        assert annual_div == 2.0
        assert cagr is None

    @pytest.mark.parametrize(
        ("amounts", "expected_d0", "expected_growth"),
        [
            pytest.param(
                {**{year: 0.5 for year in range(2010, 2020)}, "2020-03-15": 0.5}, 0.0, None, id="stopped-q1-2020"
            ),
            pytest.param(
                {
                    **{year: 0.5 for year in range(2010, 2020)},
                    "2020-03-15": 0.5,
                    "2024-03-15": 0.45,
                    **{f"2024-{month:02d}-15": 0.5 for month in (6, 9, 12)},
                    2025: 0.5,
                    **{f"2026-{month:02d}-15": 0.5 for month in (3, 6, 9)},
                },
                2.0,
                2.0 / 1.95 - 1,
                id="suspended-2020-resumed-2024",
            ),
            pytest.param(
                {
                    **{year: 0.1 * (year - 2009) for year in range(2010, 2026)},
                    **{f"2026-{month:02d}-15": 1.7 for month in (3, 6, 9)},
                },
                1.6 + 3 * 1.7,
                (6.4 / 4.8) ** (1 / 4) - 1,
                id="regular-payer",
            ),
            pytest.param(
                {
                    2023: 0.4,
                    2024: 0.45,
                    2025: 0.5,
                    **{f"2026-{month:02d}-15": 0.5 for month in (3, 6, 9)},
                },
                2.0,
                (2.0 / 1.6) ** (1 / 2) - 1,
                id="new-payer-since-2023",
            ),
        ],
    )
    def test_cash_dividend_growth_uses_completed_years_before_today(
        self, monkeypatch, amounts, expected_d0, expected_growth
    ):
        class FixedClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime(2026, 11, 2, 12, tzinfo=UTC)

        monkeypatch.setattr("server.features.stock_selection.valuation.datetime", FixedClock)
        events = {}
        for key, amount in amounts.items():
            dates = [f"{key}-{month:02d}-15" for month in (3, 6, 9, 12)] if isinstance(key, int) else [key]
            events.update(dict.fromkeys(dates, amount))
        full_history = pd.Series(events, dtype=float)
        full_history.index = pd.DatetimeIndex(full_history.index)
        full_history = full_history.sort_index()
        six_years = full_history[full_history.index >= pd.Timestamp("2020-11-02 12:00")]

        def metrics(dividends):
            ticker = MagicMock()
            ticker.dividend_observation_kind = "cash_events"
            ticker.dividends = dividends
            return calculate_dividend_metrics(ticker)

        annual_dividend, growth = metrics(full_history)

        assert annual_dividend == pytest.approx(expected_d0)
        if expected_growth is None:
            assert growth is None
        else:
            assert growth == pytest.approx(expected_growth)
        assert metrics(six_years) == (annual_dividend, growth)

    def test_cash_dividend_gap_preserves_trailing_d0_but_suppresses_h_premium(self):
        now = datetime.now(UTC).replace(tzinfo=None)
        ticker = MagicMock()
        ticker.dividend_observation_kind = "cash_events"
        ticker.dividends = pd.Series(
            [1.0, 1.0, 4.0, 4.0, 2.0],
            index=pd.to_datetime(
                [
                    "2021-06-30",
                    "2022-06-30",
                    "2024-06-30",
                    "2025-06-30",
                    (now - timedelta(days=30)).date().isoformat(),
                ]
            ),
        )

        annual_dividend, cagr = calculate_dividend_metrics(ticker)
        fair_value, warnings = _ddm_h_model(annual_dividend, 0.15, 0.05, cagr, 5)

        assert annual_dividend == 2.0
        assert cagr is None
        assert fair_value == pytest.approx(21.0)
        assert any("without an H-premium" in warning for warning in warnings)

    @pytest.mark.parametrize(
        ("timezone_name", "boundary_date"),
        [
            ("Pacific/Kiritimati", "current_start"),
            ("America/Adak", "previous_end"),
        ],
    )
    def test_cash_dividend_year_grouping_preserves_provider_wall_calendar(
        self,
        timezone_name,
        boundary_date,
    ):
        current_year = datetime.now(UTC).year
        boundary = (
            f"{current_year}-01-01 00:30" if boundary_date == "current_start" else f"{current_year - 1}-12-31 23:30"
        )
        date_values = [
            f"{current_year - 3}-01-01 12:00",
            f"{current_year - 3}-06-01 12:00",
            f"{current_year - 2}-06-01 12:00",
            f"{current_year - 1}-06-01 12:00",
            boundary,
        ]

        def metrics(index):
            ticker = MagicMock()
            ticker.dividend_observation_kind = "cash_events"
            ticker.dividends = pd.Series([1.0, 1.0, 4.0, 8.0, 8.0], index=index)
            return calculate_dividend_metrics(ticker)

        naive = metrics(pd.DatetimeIndex(date_values))
        provider_zoned = metrics(pd.DatetimeIndex(date_values, tz=timezone_name))

        assert provider_zoned == pytest.approx(naive)

    @pytest.mark.parametrize("malformation", ["future", "out_of_order"])
    def test_cash_dividends_reject_malformed_observation_time(self, malformation):
        now = datetime.now(UTC).replace(tzinfo=None)
        dates = [now - timedelta(days=2), now - timedelta(days=1)]
        if malformation == "future":
            dates[-1] = now + timedelta(days=1)
        else:
            dates.reverse()
        ticker = MagicMock()
        ticker.dividend_observation_kind = "cash_events"
        ticker.dividends = pd.Series([1.0, 100.0], index=pd.DatetimeIndex(dates))

        assert calculate_dividend_metrics(ticker) == (0.0, None)


class TestNegativeNetIncomeWarning:
    def test_ni_zero_growth_warning(self):
        dates = pd.to_datetime(["2024-12-31", "2023-12-31"])
        income = pd.DataFrame({"Net Income": [-500_000, -400_000]}, index=dates).T
        bs = pd.DataFrame({"Stockholders Equity": [5_000_000, 4_500_000]}, index=dates).T
        cf = pd.DataFrame(
            {
                "Cash Dividends Paid": [0, 0],
                "Depreciation And Amortization": [100_000, 90_000],
                "Capital Expenditure": [-50_000, -40_000],
                "Change In Working Capital": [0, 0],
                "Net Short Term Debt Issuance": [0, 0],
                "Net Long Term Debt Issuance": [0, 0],
            },
            index=dates,
        ).T

        retention, roe, growth, _, warns = calculate_growth_params(income, bs, cf)
        assert retention == 0.0
        assert growth == 0.0
        assert any("Net income" in w and "0%" in w for w in warns)


class TestSignalThresholds:
    def test_config_default_thresholds(self):
        cfg = ValuationConfig(tickers=["AAPL"])
        assert cfg.undervalued_threshold == 0.85
        assert cfg.overvalued_threshold == 1.15


class TestNominalGrowthRate:
    def test_default_br_growth_rate_is_nominal(self):
        cfg = ValuationConfig(tickers=["HGLG11.SA"])
        assert cfg.br_growth_rate == 0.05

    def test_api_default_matches(self):
        from server.features.stock_selection.routes import ValuationRequest

        req = ValuationRequest(tickers=["HGLG11.SA"])
        assert req.br_growth_rate == 0.05


class TestGrowthPolicy:
    def test_growth_below_cap_not_affected(self):
        dates = pd.to_datetime(["2024-12-31", "2023-12-31"])
        income = pd.DataFrame({"Net Income": [1_000_000, 900_000]}, index=dates).T
        bs = pd.DataFrame({"Stockholders Equity": [5_000_000, 4_500_000]}, index=dates).T
        cf = pd.DataFrame(
            {
                "Cash Dividends Paid": [-200_000, -180_000],
                "Depreciation And Amortization": [0, 0],
                "Capital Expenditure": [0, 0],
                "Change In Working Capital": [0, 0],
                "Net Short Term Debt Issuance": [0, 0],
                "Net Long Term Debt Issuance": [0, 0],
            },
            index=dates,
        ).T

        _, _, growth, _, warns = calculate_growth_params(income, bs, cf, roic=0.15)
        assert growth == pytest.approx(0.12, abs=1e-12)
        assert not any("capped" in w.lower() for w in warns)


class TestBRStockNormalization:
    def test_br_stock_tickers(self):
        assert normalize_ticker("PETR4") == "PETR4.SA"

    def test_bdr_tickers(self):
        assert normalize_ticker("AAPL34") == "AAPL34.SA"
        assert normalize_ticker("MSFT34") == "MSFT34.SA"


class TestETFDetection:
    def test_unknown_suffix_candidate_fails_closed_until_provider_resolution(self):
        assert detect_asset_type("ABCD11.SA") == "unknown"
        assert detect_asset_type("ABCD11.SA", {"currency": "BRL"}) == "unknown"

    @pytest.mark.parametrize(
        ("ticker", "info"),
        [
            (
                "BPAC11.SA",
                {"quoteType": "EQUITY", "sector": "Financial Services", "industry": "Banks—Diversified"},
            ),
            (
                "KLBN11.SA",
                {"quoteType": "EQUITY", "sector": "Basic Materials", "industry": "Paper & Paper Products"},
            ),
        ],
    )
    def test_b3_unit_candidates_do_not_become_fiis_from_generic_equity_metadata(self, ticker, info):
        assert detect_asset_type(ticker, info) == "unknown"
        assert is_brazilian_fii_ticker(ticker, info) is False

    @pytest.mark.parametrize(
        "info",
        [
            {"quoteType": "EQUITY", "sector": {"malformed": True}},
            {"quoteType": "EQUITY", "industry": "REIT\nInjected"},
            {"quoteType": "EQUITY", "industry": "x" * 201},
        ],
    )
    def test_provider_asset_identity_rejects_unsafe_external_metadata(self, info):
        with pytest.raises(ValueError, match="Provider asset metadata"):
            detect_asset_type("HGLG11.SA", info)


def _recent_price_index(periods: int) -> pd.DatetimeIndex:
    return pd.date_range(
        end=pd.Timestamp.now(tz=UTC).tz_localize(None).normalize(),
        periods=periods,
        freq="D",
    )


def _quarterly_dividend_index(full_years: int) -> pd.DatetimeIndex:
    today = pd.Timestamp.now(tz=UTC).tz_localize(None).normalize()
    dates = pd.DatetimeIndex(
        [
            pd.Timestamp(year, month, 15)
            for year in range(today.year - full_years, today.year + 1)
            for month in (3, 6, 9, 12)
        ]
    )
    return dates[dates <= today]


def _make_mock_stock_ticker():
    t = MagicMock()
    t.info = {
        "longName": "Test Corp",
        "currency": "USD",
        "financialCurrency": "USD",
        "beta": 1.1,
        "sharesOutstanding": 1_000_000,
        "sector": "Technology",
        "industry": "Software",
    }
    hist = pd.DataFrame(
        {"Close": [100.0, 101.0, 99.0]},
        index=_recent_price_index(3),
    )
    t.history.return_value = hist

    dates = pd.to_datetime([fiscal_year_end(), fiscal_year_end(1), fiscal_year_end(2)])

    t.financials = pd.DataFrame(
        {
            "Net Income": [10_000_000, 9_000_000, 8_000_000],
            "Operating Income": [13_000_000, 12_000_000, 11_000_000],
            "Tax Provision": [3_000_000, 2_800_000, 2_600_000],
            "Pretax Income": [12_000_000, 11_000_000, 10_000_000],
            "Diluted Average Shares": [1_050_000, 1_040_000, 1_030_000],
        },
        index=dates,
    ).T

    t.balance_sheet = pd.DataFrame(
        {
            "Stockholders Equity": [50_000_000, 45_000_000, 40_000_000],
            "Total Debt": [20_000_000, 18_000_000, 16_000_000],
            "Cash Cash Equivalents And Short Term Investments": [5_000_000, 4_000_000, 3_500_000],
            "Total Current Assets": [15_000_000, 14_000_000, 13_000_000],
            "Total Current Liabilities": [8_000_000, 7_500_000, 7_000_000],
        },
        index=dates,
    ).T

    t.cashflow = pd.DataFrame(
        {
            "Depreciation And Amortization": [2_000_000, 1_800_000, 1_600_000],
            "Capital Expenditure": [-3_000_000, -2_800_000, -2_600_000],
            "Change In Working Capital": [500_000, 400_000, 300_000],
            "Net Short Term Debt Issuance": [0, 0, 0],
            "Net Long Term Debt Issuance": [1_000_000, 800_000, 600_000],
            "Cash Dividends Paid": [-2_000_000, -1_800_000, -1_600_000],
        },
        index=dates,
    ).T

    t.dividends = pd.Series(0.5, index=_quarterly_dividend_index(1))

    return t


class TestValueStockIntegration:
    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_missing_price_currency_fails_closed(self, mock_yf_ticker):
        mock_t = _make_mock_stock_ticker()
        del mock_t.info["currency"]
        mock_yf_ticker.return_value = mock_t

        result = value_stock(
            "TEST",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["TEST"]),
        )

        assert result.currency is None
        assert result.fair_value is None
        assert result.signal == "unknown"
        assert "Diagnostic ID:" in result.error

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_end_to_end(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_stock_ticker()
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["TEST"])
        result = value_stock("TEST", market, cfg)

        assert result.error is None
        assert result.price == 99.0
        assert result.fair_value is not None
        assert result.fair_value > 0
        assert result.signal in ("undervalued", "overvalued", "fair")
        assert result.cost_of_equity > 0
        assert result.fcfe_growth is not None
        assert result.implied_growth is not None or result.fcfe <= 0

    def test_positive_fcfe_explains_reverse_dcf_growth_outside_supported_range(self):
        ticker = _make_mock_stock_ticker()
        ticker.history.return_value = pd.DataFrame(
            {"Close": [1_000_000_000.0] * 3},
            index=_recent_price_index(3),
        )

        result = value_stock(
            "TEST",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["TEST"]),
            info=ticker.info,
            ticker_obj=ticker,
        )

        assert result.error is None
        assert result.fcfe > 0
        assert result.implied_growth is None
        assert any(
            warning.startswith("Implied growth unavailable — no finite reverse-DCF solution")
            for warning in result.warnings
        )

    @pytest.mark.parametrize("statement_currency", [None, "EUR"])
    def test_missing_or_mismatched_statement_currency_fails_closed(self, statement_currency):
        ticker = _make_mock_stock_ticker()
        ticker.info["financialCurrency"] = statement_currency

        result = value_stock(
            "TEST",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["TEST"]),
            info=ticker.info,
            ticker_obj=ticker,
        )

        assert result.error is not None
        assert result.signal == "unknown"
        assert result.fair_value is None
        assert result.price_to_fair_value is None

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_nan_shares_returns_unknown_not_fair_with_null_fv(self, mock_yf_ticker):
        mock_t = _make_mock_stock_ticker()
        mock_t.info["sharesOutstanding"] = np.nan
        mock_t.financials = mock_t.financials.drop(index=["Diluted Average Shares"])
        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["TEST"])

        result = value_stock("TEST", market, cfg)

        assert result.signal == "unknown"
        assert result.fair_value is None
        assert result.price_to_fair_value is None
        assert any("Shares outstanding" in w for w in result.warnings)
        assert result.diagnostic_id is not None
        assert result.diagnostic_id in result.error

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_br_stock_coe_uses_damodaran_standard(self, mock_yf_ticker):
        mock_t = _make_mock_stock_ticker()
        mock_t.info["beta"] = 1.2
        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["TEST.SA"])
        result = value_stock("TEST.SA", market, cfg)

        expected_coe = 0.043 + 1.2 * 0.055 + 0.035
        assert result.cost_of_equity == pytest.approx(expected_coe, abs=1e-4)
        assert result.cost_of_equity < 0.16


class TestValueFiiIntegration:
    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_missing_dividends_return_safe_diagnostic(self, mock_yf_ticker):
        ticker = MagicMock()
        ticker.info = {"longName": "Test FII", "currency": "BRL", "beta": 0.7}
        ticker.history.return_value = pd.DataFrame({"Close": [100.0]}, index=pd.DatetimeIndex([datetime.now(UTC)]))
        ticker.dividends = pd.Series(dtype=float)
        mock_yf_ticker.return_value = ticker

        result = value_fii(
            "HGLG11.SA",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035),
            ValuationConfig(tickers=["HGLG11.SA"]),
        )

        assert result.diagnostic_id is not None
        assert result.diagnostic_id in result.error
        assert result.signal == "unknown"

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_non_br_ticker_drops_country_risk_premium(self, mock_yf_ticker):
        mock_t = MagicMock()
        mock_t.info = {"longName": "US Dividend Stock", "currency": "USD", "beta": 0.9}
        hist = pd.DataFrame(
            {"Close": [50.0, 51.0, 49.5]},
            index=_recent_price_index(3),
        )
        mock_t.history.return_value = hist
        mock_t.dividends = pd.Series(0.5, index=_quarterly_dividend_index(1))
        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["KO"])
        result = value_fii("KO", market, cfg)
        expected_coe = 0.043 + 0.9 * 0.055
        assert abs(result.cost_of_equity - round(expected_coe, 4)) < 1e-4
        assert result.cost_of_equity < market.us_risk_free_rate + 0.9 * market.us_erp + 0.001

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_end_to_end(self, mock_yf_ticker):
        mock_t = MagicMock()
        mock_t.info = {
            "longName": "Test FII",
            "currency": "BRL",
            "beta": 0.7,
            "priceToBook": 0.95,
        }
        hist = pd.DataFrame(
            {"Close": [100.0, 101.0, 99.0]},
            index=_recent_price_index(3),
        )
        mock_t.history.return_value = hist

        mock_t.dividends = pd.Series(2.0, index=_quarterly_dividend_index(3))

        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["HGLG11.SA"])
        result = value_fii("HGLG11.SA", market, cfg)

        assert result.error is None
        assert result.price == 99.0
        assert result.fair_value is not None
        assert result.fair_value > 0
        assert result.signal in ("undervalued", "overvalued", "fair")
        assert result.cost_of_equity > 0
        assert result.dividend_yield is not None


class TestEnhancedAssetTypeDetection:
    def test_financial_via_sector(self):
        info = {"sector": "Financial Services", "industry": "Banks—Diversified"}
        assert detect_asset_type("JPM", info=info) == "financial"

    def test_reit_via_industry(self):
        info = {"sector": "Real Estate", "industry": "REIT—Diversified"}
        assert detect_asset_type("O", info=info) == "reit"

    def test_reit_takes_priority_over_financial(self):
        info = {"sector": "Financial Services", "industry": "REIT—Mortgage"}
        assert detect_asset_type("NLY", info=info) == "reit"


class TestDDMHelper:
    def test_basic_gordon(self):
        pv, warns = _ddm_h_model(8.0, 0.10, 0.02, 0.02, 5)
        assert pv is not None
        assert pv == pytest.approx(102.0, abs=0.1)
        assert len(warns) == 0

    def test_missing_short_growth_uses_gordon_without_unsourced_discount(self):
        pv, warns = _ddm_h_model(8.0, 0.10, 0.02, None, 5)

        assert pv == pytest.approx(102.0)
        assert any("without an H-premium" in warning for warning in warns)

    def test_undefined_when_coe_le_growth(self):
        pv, warns = _ddm_h_model(8.0, 0.02, 0.05, None, 5)
        assert pv is None
        assert any("undefined" in w.lower() for w in warns)

    @pytest.mark.parametrize("invalid", [float("nan"), float("inf")])
    def test_nonfinite_growth_fails_closed(self, invalid):
        pv, warns = _ddm_h_model(8.0, 0.10, 0.02, invalid, 5)

        assert pv is None
        assert any("supported domain" in warning for warning in warns)

    def test_negative_div_cagr_warning(self):
        _, warns = _ddm_h_model(8.0, 0.10, 0.02, -0.05, 5)
        assert any("negative" in w.lower() for w in warns)

    def test_h_model_subtracts_below_normal_growth(self):
        pv, _ = _ddm_h_model(annual_div=8.0, coe=0.10, g_long=0.05, g_short=0.02, projection_years=6)
        assert pv is not None
        assert pv == pytest.approx(153.6, abs=0.5)
        gordon_pv = 8.0 * 1.05 / 0.05
        assert pv < gordon_pv

    def test_h_model_above_normal_growth_unchanged(self):
        pv, _ = _ddm_h_model(annual_div=8.0, coe=0.10, g_long=0.02, g_short=0.08, projection_years=6)
        assert pv is not None
        gordon_pv = 8.0 * 1.02 / 0.08
        assert pv > gordon_pv


class TestQualityResultSerialization:
    def test_to_dict_sanitizes_nonfinite_values(self):
        from server.features.stock_selection.stock_screening import QualityResult

        r = QualityResult(
            ticker="TEST",
            cached_at="2026-05-08T00:00:00Z",
            eps_momentum=float("nan"),
            price_momentum=float("inf"),
            f_score=8,
        )
        d = r.to_dict()
        assert d["eps_momentum"] is None
        assert d["price_momentum"] is None
        assert d["f_score"] == 8
        import json as _json

        _json.dumps(d, allow_nan=False)


class TestTickerResultSerialization:
    def test_to_dict_sanitizes_nonfinite_values(self):
        from server.features.stock_selection.valuation import TickerResult

        r = TickerResult(
            ticker="TEST",
            type="stock",
            fair_value=float("nan"),
            pe_ratio=float("inf"),
            price=100.0,
        )
        d = r.to_dict()
        assert d["fair_value"] is None
        assert d["pe_ratio"] is None
        assert d["price"] == 100.0
        import json as _json

        _json.dumps(d, allow_nan=False)


class TestValueFiiBelowNormalGrowth:
    def test_fii_cash_dividend_gap_uses_gordon_without_h_premium(self):
        now = datetime.now(UTC).replace(tzinfo=None)
        ticker = MagicMock()
        ticker.info = {"beta": 1.0, "longName": "Synthetic FII", "currency": "BRL"}
        ticker.history.return_value = pd.DataFrame(
            {"Close": [100.0]},
            index=_recent_price_index(1),
        )
        ticker.dividend_observation_kind = "cash_events"
        ticker.dividends = pd.Series(
            [1.0, 1.0, 4.0, 4.0, 2.0],
            index=pd.to_datetime(
                [
                    "2021-06-30",
                    "2022-06-30",
                    "2024-06-30",
                    "2025-06-30",
                    (now - timedelta(days=30)).date().isoformat(),
                ]
            ),
        )
        market = MarketData(us_risk_free_rate=0.05, us_erp=0.05, br_country_risk=0.05)
        cfg = ValuationConfig(tickers=["HGLG11.SA"], br_growth_rate=0.05, projection_years=5)

        result = value_fii("HGLG11.SA", market, cfg, ticker_obj=ticker)

        assert result.annual_dividend == 2.0
        assert result.dividend_growth is None
        assert result.fair_value == 21.0
        assert any("without an H-premium" in warning for warning in result.warnings)

    def test_fii_without_observed_growth_uses_gordon_value(self):
        from unittest.mock import MagicMock, patch

        from server.features.stock_selection.valuation import (
            DEFAULT_BR_GROWTH_RATE,
            MarketData,
            ValuationConfig,
            value_fii,
        )

        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["HGLG11.SA"])

        import pandas as _pd

        mock_t = MagicMock()
        mock_t.info = {
            "regularMarketPrice": 168.0,
            "trailingAnnualDividendRate": 8.0,
            "beta": 1.0,
            "longName": "HGLG11 FII",
            "currency": "BRL",
        }
        mock_t.history.return_value = _pd.DataFrame(
            {"Close": [167.0, 168.0, 168.5, 167.5, 168.0]},
            index=_recent_price_index(5),
        )
        from datetime import datetime as _dt
        from datetime import timedelta as _td

        dates = [_dt.now(UTC) - _td(days=30 * i) for i in range(11, -1, -1)]
        mock_t.dividends = _pd.Series(
            [8.0 / 12] * 12,
            index=_pd.DatetimeIndex(dates),
        )

        with patch("server.features.stock_selection.valuation.yf.Ticker", return_value=mock_t):
            r = value_fii("HGLG11.SA", market, cfg)

        assert r.fair_value is not None
        gordon_pv = 8.0 * (1 + DEFAULT_BR_GROWTH_RATE) / (1.0 * 0.055 + 0.043 + 0.035 - DEFAULT_BR_GROWTH_RATE)
        assert r.fair_value == round(gordon_pv, 2)
        assert any("without an H-premium" in warning for warning in r.warnings)

    def test_non_positive_h_model_value_is_invalid_not_undervalued(self):
        from datetime import datetime as _dt

        market = MarketData(
            us_risk_free_rate=0.04,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.13,
        )
        cfg = ValuationConfig(tickers=["HGLG11.SA"], projection_years=6)

        mock_t = MagicMock()
        mock_t.info = {"beta": 1.0, "longName": "HGLG11 FII", "currency": "BRL"}
        mock_t.history.return_value = pd.DataFrame(
            {"Close": [100.0, 100.0, 100.0]},
            index=_recent_price_index(3),
        )
        today = pd.Timestamp.now(tz=UTC).tz_localize(None).normalize()
        mock_t.dividends = pd.Series(
            [256.0, 128.0, 64.0, 16.0, 8.0, 4.0],
            index=pd.DatetimeIndex([_dt(year, 12, 31) for year in range(today.year - 5, today.year)] + [today]),
        )

        result = value_fii("HGLG11.SA", market, cfg, ticker_obj=mock_t)

        assert result.dividend_growth is not None
        assert result.dividend_growth < -0.50
        assert result.fair_value is None
        assert result.price_to_fair_value is None
        assert result.signal == "n/a"
        assert any("Non-positive H-Model value" in w for w in result.warnings)


class TestPublishedValuationIdentity:
    @staticmethod
    def _reit_ticker(price):
        ticker = MagicMock()
        ticker.history.return_value = pd.DataFrame({"Close": [price]}, index=_recent_price_index(1))
        ticker.financials = pd.DataFrame()
        ticker.cashflow = pd.DataFrame()
        return ticker

    @staticmethod
    def _attach_provenance(result):
        observed_at = datetime.now(UTC).isoformat()
        result.data_provenance = {
            "provider": "yfinance",
            "ticker": "O",
            "denominations": {
                "price_currency": result.currency,
                "statement_currency": result.statement_currency,
            },
            "observations": {
                key: {
                    "source": "yfinance",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": digest * 64,
                }
                for key, digest in {"history": "a", "dividends": "b"}.items()
            },
        }

    @pytest.mark.parametrize(
        ("price", "raw_fair_value", "expected_fair_value", "expected_ratio", "expected_signal"),
        [
            (84.96, 100.0, 100.0, 0.85, "fair"),
            (16.99, 20.0, 20.0, 0.85, "fair"),
            (10.0, 1.233996, 1.23, 8.13, "overvalued"),
        ],
    )
    def test_reit_publishes_ratio_and_signal_from_cent_rounded_fair_value(
        self,
        price,
        raw_fair_value,
        expected_fair_value,
        expected_ratio,
        expected_signal,
    ):
        market = MarketData(us_risk_free_rate=0.04, us_erp=0.05)
        cfg = ValuationConfig(tickers=["O"], scenarios_enabled=False)
        with (
            patch("server.features.stock_selection.valuation.calculate_dividend_metrics", return_value=(1.0, None)),
            patch("server.features.stock_selection.valuation._ddm_h_model", return_value=(raw_fair_value, [])),
        ):
            result = value_reit(
                "O",
                market,
                cfg,
                info={"currency": "USD", "beta": 1.0, "sharesOutstanding": 1},
                ticker_obj=self._reit_ticker(price),
            )
        self._attach_provenance(result)

        assert result.fair_value == expected_fair_value
        assert result.price_to_fair_value == expected_ratio
        assert result.signal == expected_signal
        with pytest.raises(ValueError, match="ddm value inconsistent"):
            validate_valuation_result_dict(result.to_dict(), scenarios_enabled=False)

    def test_reit_scenarios_derive_ratios_from_published_fair_values(self):
        market = MarketData(us_risk_free_rate=0.04, us_erp=0.05)
        cfg = ValuationConfig(tickers=["O"], scenarios_enabled=True)
        with (
            patch("server.features.stock_selection.valuation.calculate_dividend_metrics", return_value=(1.0, None)),
            patch("server.features.stock_selection.valuation._ddm_h_model", return_value=(2.0, [])),
            patch("server.features.stock_selection.valuation.ddm_h_model_scenarios", return_value=(1.233996, 3.456789)),
        ):
            result = value_reit(
                "O",
                market,
                cfg,
                info={"currency": "USD", "beta": 1.0, "sharesOutstanding": 1},
                ticker_obj=self._reit_ticker(10.0),
            )
        self._attach_provenance(result)

        assert (result.fair_value_bear, result.pfv_bear) == (1.23, 8.13)
        assert (result.fair_value_bull, result.pfv_bull) == (3.46, 2.89)
        with pytest.raises(ValueError, match="ddm value inconsistent"):
            validate_valuation_result_dict(result.to_dict(), scenarios_enabled=True)


class TestValuationEngineDataSource:
    def test_sharadar_requires_api_key(self):
        with pytest.raises(ValueError, match="requires its configured provider"):
            ValuationEngine(data_source="sharadar")

    @patch("server.features.stock_selection.valuation.value_stock")
    @patch("server.features.stock_selection.valuation.fetch_market_data")
    def test_cancelled_valuation_stops_before_later_tickers(self, fetch_market, value_stock_mock):
        cancelled = False
        engine = ValuationEngine()
        ticker_obj = MagicMock()
        ticker_obj.provenance.return_value = {
            "provider": "yfinance",
            "ticker": "AAPL",
            "observations": {},
        }
        engine._resolve_ticker = MagicMock(side_effect=lambda ticker: (ticker_obj, {"quoteType": "EQUITY"}, "stock"))
        fetch_market.return_value = MarketData(us_risk_free_rate=0.04, us_erp=0.05)

        def value_first(ticker, *_args, **_kwargs):
            nonlocal cancelled
            cancelled = True
            return TickerResult(ticker=ticker, type="stock", model="fcfe")

        def cancel_check():
            if cancelled:
                raise StockSelectionAbandoned("cancelled")

        value_stock_mock.side_effect = value_first

        with pytest.raises(StockSelectionAbandoned, match="cancelled"):
            engine.run(ValuationConfig(tickers=["AAPL", "MSFT"]), cancel_check=cancel_check)

        value_stock_mock.assert_called_once()

    def test_sharadar_valuation_runs_tickers_concurrently_with_serial_rows(self, tmp_path, monkeypatch, market_fixture):
        import server.features.stock_selection.stock_screening as stock_screening

        def without_timestamps(value):
            if isinstance(value, dict):
                return {
                    key: without_timestamps(item)
                    for key, item in value.items()
                    if key not in {"retrieved_at", "source_fetched_at"}
                }
            if isinstance(value, list):
                return [without_timestamps(item) for item in value]
            return value

        tickers = [f"SYN{letter}" for letter in "ABC"]
        monkeypatch.setattr(
            "server.features.stock_selection.valuation.fetch_market_data",
            lambda *_args, **_kwargs: MarketData(
                us_risk_free_rate=0.04, us_erp=0.05, fetched_at=datetime.now(UTC).isoformat()
            ),
        )
        overlap = threading.Barrier(2, timeout=5)
        arrived = set()
        lock = threading.Lock()

        def wait_for_second_ticker(_operation, ticker):
            with lock:
                first_arrival = ticker in tickers and ticker not in arrived and len(arrived) < 2
                if first_arrival:
                    arrived.add(ticker)
            if first_arrival:
                overlap.wait()

        runs = {}
        for workers, gate in ((1, None), (8, wait_for_second_ticker)):
            monkeypatch.setattr(stock_screening, "SHARADAR_TICKER_WORKERS", workers)
            tables = market_fixture(tickers, gate=gate)
            engine = ValuationEngine(
                str(tmp_path / str(workers)), data_source="sharadar", provider=tables.provider(max_age_hours=24)
            )
            runs[workers] = (engine.run(ValuationConfig(tickers=tickers))["results"], tables)

        serial_rows, serial_tables = runs[1]
        rows, tables = runs[8]
        assert serial_tables.max_active == 1
        assert tables.max_active > 1
        assert [row["ticker"] for row in rows] == tickers
        assert all(row["error"] is None and row["beta"] is not None for row in rows)
        assert without_timestamps(rows) == without_timestamps(serial_rows)
        assert all(body["max_age_hours"] == 24 for _operation, body in tables.calls)

    def test_valuation_metadata_explicitly_requires_provider_beta(self):
        engine = ValuationEngine(data_source="sharadar", provider=MagicMock(provider_id="sharadar"))
        engine._provider.info = MagicMock(return_value={"quoteType": "EQUITY", "beta": 1.0})

        ticker = engine._make_ticker("AAPL")

        assert ticker.info["beta"] == 1.0
        engine._provider.info.assert_called_once_with("AAPL", beta=True)

    def test_yfinance_adapter_preserves_canonical_class_share_result_identity(self):
        engine = ValuationEngine(data_source="yfinance")

        with patch("server.features.stock_selection.stock_screening.yf.Ticker") as yfinance_ticker:
            ticker = engine._make_ticker("BRK.B")
            _ = ticker._yf

        assert ticker.ticker == "BRK.B"
        yfinance_ticker.assert_called_once_with("BRK-B")

    def test_confirmed_brazilian_etf_keeps_requested_provider(self):
        engine = ValuationEngine(data_source="sharadar", provider=MagicMock(provider_id="sharadar"))
        engine._provider.info = MagicMock(return_value={"quoteType": "ETF"})

        ticker, info, asset_type = engine._resolve_ticker("ABCD11.SA")

        assert ticker.source == "sharadar"
        assert info["quoteType"] == "ETF"
        assert asset_type == "etf"

    @pytest.mark.parametrize("model", ["auto", "excess_return"])
    @patch("server.features.stock_selection.valuation.fetch_market_data")
    def test_empty_optional_dividends_do_not_invalidate_complete_rows(self, fetch_market, model):
        from server.features.stock_selection.stock_screening import TickerData

        raw_ticker = _make_mock_stock_ticker()
        raw_ticker.get_dividends.return_value = pd.Series(dtype=float)
        wrapped = TickerData("AAPL", source="yfinance")
        wrapped._TickerData__yf = raw_ticker
        engine = ValuationEngine()
        engine._make_ticker = MagicMock(return_value=wrapped)
        fetch_market.return_value = MarketData(us_risk_free_rate=0.04, us_erp=0.05)
        overrides = {} if model == "auto" else {"AAPL": model}

        payload = engine.run(ValuationConfig(tickers=["AAPL"], model_overrides=overrides))
        row = payload["results"][0]

        assert row["error"] is None
        assert row["fair_value"] is not None
        assert row["data_provenance"]["observations"]["dividends"]["status"] == "unavailable"
        validate_valuation_result_dict(row, expected_model=model)

    @pytest.mark.asyncio
    async def test_the_valuation_route_reads_provider_data_no_older_than_twenty_four_hours(
        self, monkeypatch, market_fixture
    ):
        from httpx import ASGITransport, AsyncClient

        from server.api import app
        from server.plugins import market as market_plugins

        tables = market_fixture(["AAPL"])
        requested = []

        def provider(data_source, *, max_age_hours=market_plugins.STANDARD_MAX_AGE_HOURS):
            requested.append((data_source, max_age_hours))
            return tables.provider(max_age_hours=max_age_hours)

        def run_one_read(engine, cfg, *, cancel_check=None):
            assert engine._make_ticker("AAPL").info
            raise RuntimeError("synthetic stop after one provider read")

        monkeypatch.setattr(market_plugins, "market_provider", provider)
        monkeypatch.setattr(ValuationEngine, "run", run_one_read)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            await client.post("/api/valuation", json={"tickers": ["AAPL"], "data_source": "sharadar"})

        assert requested == [("sharadar", 24)]
        assert tables.calls == [("info", {"ticker": "AAPL", "beta": True, "max_age_hours": 24})]

    def test_ambiguous_brazilian_suffix_fails_closed_without_provider_metadata(self):
        engine = ValuationEngine()
        ticker = MagicMock()
        ticker.info = {}
        engine._make_ticker = MagicMock(return_value=ticker)

        with pytest.raises(ProviderDataUnavailable, match="metadata is unavailable"):
            engine._resolve_ticker("ABCD11.SA")

    def test_ambiguous_brazilian_suffix_fails_closed_with_incomplete_provider_metadata(self):
        engine = ValuationEngine()
        ticker = MagicMock()
        ticker.info = {"currency": "BRL"}
        engine._make_ticker = MagicMock(return_value=ticker)

        with pytest.raises(ProviderDataUnavailable, match="Brazilian ticker classification"):
            engine._resolve_ticker("ABCD11.SA")

    @pytest.mark.parametrize(
        "info",
        [
            {"quoteType": "EQUITY", "sector": "Financial Services", "industry": "Banks—Diversified"},
            {"quoteType": "EQUITY", "sector": "Basic Materials", "industry": "Paper & Paper Products"},
        ],
    )
    def test_b3_unit_metadata_never_enters_the_fii_valuation_route(self, info):
        engine = ValuationEngine(data_source="sharadar", provider=MagicMock(provider_id="sharadar"))
        engine._provider.info = MagicMock(return_value={"quoteType": "EQUITY"})
        fallback = MagicMock(source="yfinance")
        fallback.info = info
        engine._make_ticker = MagicMock(return_value=fallback)

        with (
            patch("server.features.stock_selection.stock_screening.TickerData", return_value=fallback),
            pytest.raises(ProviderDataUnavailable, match="confirmed non-FII"),
        ):
            engine._resolve_ticker("BPAC11.SA")

    @patch("server.features.stock_selection.valuation._valid_valuation_provenance", return_value=True)
    @patch("server.features.stock_selection.valuation.fetch_market_data")
    @patch("server.features.stock_selection.valuation.value_fii")
    def test_ddm_override_preserves_provider_asset_type(self, value_fii_mock, fetch_market, _provenance_check):
        engine = ValuationEngine(data_source="sharadar", provider=MagicMock(provider_id="sharadar"))
        ticker = MagicMock(source="sharadar")
        ticker.provenance.return_value = {
            "provider": "sharadar",
            "ticker": "KO",
            "observations": {},
            "source_observations": [],
        }
        engine._resolve_ticker = MagicMock(return_value=(ticker, {"quoteType": "EQUITY"}, "stock"))
        fetch_market.return_value = MarketData(us_risk_free_rate=0.04, us_erp=0.05)
        value_fii_mock.return_value = TickerResult(ticker="KO", type="fii", model="ddm", currency="USD")

        payload = engine.run(ValuationConfig(tickers=["KO"], model_overrides={"KO": "ddm"}))

        assert payload["results"][0]["type"] == "stock"
        assert payload["results"][0]["model"] == "ddm"
        assert payload["results"][0]["data_provenance"]["provider"] == "sharadar"

    @pytest.mark.parametrize(
        ("ticker", "asset_type"),
        [("JPM", "financial"), ("HGLG11.SA", "fii")],
    )
    @patch("server.features.stock_selection.valuation.fetch_market_data")
    @patch("server.features.stock_selection.valuation.value_stock")
    def test_fcfe_override_drops_stock_only_pe_history(
        self,
        value_stock_mock,
        fetch_market,
        ticker,
        asset_type,
    ):
        engine = ValuationEngine()
        ticker_obj = MagicMock(source="yfinance")
        ticker_obj.provenance.return_value = {
            "provider": "yfinance",
            "ticker": ticker,
            "observations": {},
        }
        engine._resolve_ticker = MagicMock(return_value=(ticker_obj, {"quoteType": "EQUITY"}, asset_type))
        fetch_market.return_value = MarketData(us_risk_free_rate=0.04, us_erp=0.05)
        value_stock_mock.return_value = TickerResult(
            ticker=ticker,
            type="stock",
            model="fcfe",
            pe_history={
                "values": [8.0, 10.0, 12.0],
                "p25": 9.0,
                "median": 10.0,
                "p75": 11.0,
                "current": 10.0,
                "current_percentile": 0.5,
            },
        )

        payload = engine.run(ValuationConfig(tickers=[ticker], model_overrides={ticker: "fcfe"}))

        assert payload["results"][0]["type"] == asset_type
        assert payload["results"][0]["model"] == "fcfe"
        assert payload["results"][0]["pe_history"] is None

    @staticmethod
    def _ticker(info, price=100.0):
        ticker = MagicMock()
        ticker.info = info
        ticker.history.return_value = pd.DataFrame({"Close": [price]}, index=_recent_price_index(1))
        ticker.provenance.return_value = {
            "provider": "yfinance",
            "ticker": "SPY" if info.get("quoteType") == "ETF" else "AAPL",
            "observations": {"info": {"source": "yfinance"}},
        }
        return ticker

    @patch("server.features.stock_selection.valuation.fetch_market_data")
    def test_etf_only_batch_does_not_fetch_unneeded_market_inputs(self, fetch_market):
        engine = ValuationEngine()
        engine._make_ticker = MagicMock(
            return_value=self._ticker({"quoteType": "ETF", "longName": "SPDR S&P 500 ETF", "currency": "USD"})
        )

        result = engine.run(ValuationConfig(tickers=["SPY"]))

        fetch_market.assert_not_called()
        assert result["market_data"]["status"] == "not_required"
        assert result["results"][0]["type"] == "etf"
        assert result["results"][0]["error"] is None

    @patch("server.features.stock_selection.valuation.fetch_market_data")
    def test_batch_publishes_the_stock_selection_algorithm_version(self, _fetch_market):
        engine = ValuationEngine()
        engine._make_ticker = MagicMock(
            return_value=self._ticker({"quoteType": "ETF", "longName": "SPDR S&P 500 ETF", "currency": "USD"})
        )

        result = engine.run(ValuationConfig(tickers=["SPY"]))

        assert result["algorithm_version"] == SCREENING_ALGORITHM_VERSION

    @patch("server.features.stock_selection.valuation.fetch_market_data")
    def test_confirmed_etf_ignores_intrinsic_model_overrides(self, fetch_market):
        override = "ddm"
        engine = ValuationEngine()
        engine._make_ticker = MagicMock(
            return_value=self._ticker({"quoteType": "ETF", "longName": "Synthetic ETF", "currency": "USD"})
        )

        result = engine.run(ValuationConfig(tickers=["SPY"], model_overrides={"SPY": override}))

        fetch_market.assert_not_called()
        row = result["results"][0]
        assert result["market_data"]["status"] == "not_required"
        assert row["type"] == "etf"
        assert row["model"] == "none"
        assert row["fair_value"] is None
        assert row["price_to_fair_value"] is None
        assert row["signal"] == "n/a"

    @patch(
        "server.features.stock_selection.valuation.fetch_market_data", side_effect=ProviderDataUnavailable("offline")
    )
    def test_mixed_batch_keeps_etf_but_fails_market_dependent_rows(self, fetch_market):
        engine = ValuationEngine()
        tickers = {
            "SPY": self._ticker({"quoteType": "ETF", "longName": "SPDR S&P 500 ETF", "currency": "USD"}),
            "AAPL": self._ticker(
                {
                    "quoteType": "EQUITY",
                    "longName": "Apple",
                    "currency": "USD",
                    "sector": "Technology",
                }
            ),
        }
        engine._make_ticker = MagicMock(side_effect=tickers.__getitem__)

        result = engine.run(ValuationConfig(tickers=["SPY", "AAPL"]))

        fetch_market.assert_called_once()
        assert result["market_data"]["status"] == "unavailable"
        rows = {row["ticker"]: row for row in result["results"]}
        assert rows["SPY"]["error"] is None
        assert rows["AAPL"]["type"] == "stock"
        assert rows["AAPL"]["model"] == "fcfe"
        assert rows["AAPL"]["diagnostic_id"] in rows["AAPL"]["error"]

    @patch(
        "server.features.stock_selection.valuation.value_stock",
        side_effect=ProviderDataUnavailable("synthetic late failure"),
    )
    @patch("server.features.stock_selection.valuation.fetch_market_data")
    def test_brazilian_late_row_error_retains_observed_country_risk_contract(self, fetch_market, value_stock):
        observed_at = datetime.now(UTC).isoformat()
        observation = {
            "status": "observed",
            "source": "synthetic:market",
            "retrieved_at": observed_at,
            "source_fetched_at": observed_at,
            "sha256": "a" * 64,
        }
        fetch_market.return_value = MarketData(
            us_risk_free_rate=0.04,
            us_erp=0.05,
            br_country_risk=0.02,
            br_risk_free_rate=0.06,
            fetched_at=observed_at,
            provenance={
                "us_risk_free_rate": observation,
                "us_erp": observation,
                "br_country_risk": observation,
            },
        )
        engine = ValuationEngine()
        engine._make_ticker = MagicMock(
            return_value=self._ticker(
                {
                    "quoteType": "EQUITY",
                    "longName": "Synthetic Brazil Equity",
                    "currency": "BRL",
                }
            )
        )

        result = engine.run(ValuationConfig(tickers=["PETR4.SA"]))

        fetch_market.assert_called_once_with(engine.data_dir, require_brazil=True)
        value_stock.assert_called_once()
        assert result["market_data"]["status"] == "observed"
        assert result["market_data"]["br_country_risk"] == 0.02
        assert result["market_data"]["provenance"]["br_country_risk"]["status"] == "observed"
        row = result["results"][0]
        assert row["ticker"] == "PETR4.SA"
        assert row["type"] == "stock"
        assert row["error"] is not None


class TestValueETF:
    @patch("server.features.stock_selection.valuation.yf.Ticker")
    @pytest.mark.parametrize("canonical, provider", [("BRK.B", "BRK-B"), ("7203.T", "7203.T")])
    def test_direct_yfinance_fallback_uses_exact_provider_identity(self, mock_yf_ticker, canonical, provider):
        mock_t = MagicMock()
        mock_t.info = {
            "longName": "Berkshire Hathaway Inc.",
            "currency": "USD",
            "quoteType": "ETF",
        }
        mock_t.history.return_value = pd.DataFrame(
            {"Close": [500.0]},
            index=_recent_price_index(1),
        )
        mock_yf_ticker.return_value = mock_t

        result = value_etf(canonical)

        mock_yf_ticker.assert_called_once_with(provider)
        assert result.ticker == canonical
        assert result.price == 500.0

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_etf_skipped(self, mock_yf_ticker):
        mock_t = MagicMock()
        mock_t.info = {
            "longName": "SPDR S&P 500 ETF",
            "currency": "USD",
            "quoteType": "ETF",
        }
        hist = pd.DataFrame(
            {"Close": [500.0, 501.0, 499.0]},
            index=_recent_price_index(3),
        )
        mock_t.history.return_value = hist
        mock_yf_ticker.return_value = mock_t

        result = value_etf("SPY", info=mock_t.info, ticker_obj=mock_t)

        assert result.type == "etf"
        assert result.model == "none"
        assert result.fair_value is None
        assert result.signal == "n/a"
        assert result.price == 499.0
        assert any("ETF" in w for w in result.warnings)


def _make_mock_bank_ticker():
    t = MagicMock()
    t.info = {
        "longName": "Test Bank Corp",
        "currency": "USD",
        "financialCurrency": "USD",
        "beta": 1.2,
        "sharesOutstanding": 3_000_000_000,
        "sector": "Financial Services",
        "industry": "Banks—Diversified",
        "quoteType": "EQUITY",
    }
    hist = pd.DataFrame(
        {"Close": [180.0, 182.0, 179.0]},
        index=_recent_price_index(3),
    )
    t.history.return_value = hist

    dates = pd.to_datetime(["2024-12-31", "2023-12-31", "2022-12-31", "2021-12-31"])

    t.financials = pd.DataFrame(
        {
            "Net Income": [45e9, 42e9, 38e9, 40e9],
            "Diluted Average Shares": [3.1e9, 3.05e9, 3e9, 2.95e9],
        },
        index=dates,
    ).T

    t.balance_sheet = pd.DataFrame(
        {
            "Stockholders Equity": [300e9, 280e9, 260e9, 250e9],
            "Goodwill": [50e9, 50e9, 50e9, 50e9],
            "Intangible Assets": [10e9, 10e9, 10e9, 10e9],
        },
        index=dates,
    ).T

    t.cashflow = pd.DataFrame(
        {
            "Cash Dividends Paid": [-12e9, -11e9, -10e9, -9.5e9],
            "Depreciation And Amortization": [5e9, 4.8e9, 4.5e9, 4.2e9],
        },
        index=dates,
    ).T

    t.dividends = pd.Series(1.0, index=_quarterly_dividend_index(1))

    return t


class TestValueFinancialIntegration:
    @pytest.mark.parametrize("statement_currency", [None, "EUR"])
    def test_missing_or_mismatched_statement_currency_fails_closed(self, statement_currency):
        ticker = _make_mock_bank_ticker()
        ticker.info["financialCurrency"] = statement_currency

        result = value_financial(
            "JPM",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["JPM"]),
            info=ticker.info,
            ticker_obj=ticker,
        )

        assert result.error is not None
        assert result.signal == "unknown"
        assert result.fair_value is None

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_end_to_end(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_bank_ticker()
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["JPM"])
        result = value_financial("JPM", market, cfg)

        assert result.error is None
        assert result.type == "financial"
        assert result.model == "excess_return"
        assert result.price == 179.0
        assert result.fair_value is not None
        assert result.fair_value > 0
        assert result.book_value_per_share is not None
        assert result.normalized_roe is not None
        assert result.retention_ratio is not None
        assert result.excess_return_spread == published_finite_value(
            result.normalized_roe - result.cost_of_equity,
            4,
        )
        assert result.signal in ("undervalued", "overvalued", "fair")

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_normalized_roe_includes_observed_zero_income_period(self, mock_yf_ticker):
        ticker = _make_mock_bank_ticker()
        ticker.financials.loc["Net Income", ticker.financials.columns[1]] = 0.0
        mock_yf_ticker.return_value = ticker

        result = value_financial(
            "JPM",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["JPM"]),
        )

        expected = (45 / 300 + 0 / 280 + 38 / 260 + 40 / 250) / 4
        assert result.normalized_roe == pytest.approx(expected, abs=5e-5)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_tangible_book_computed(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_bank_ticker()
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["JPM"])
        result = value_financial("JPM", market, cfg)

        assert result.tangible_book_per_share is not None
        assert result.price_to_tangible_book is not None
        assert result.tangible_book_per_share < result.book_value_per_share

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_non_positive_book_value_returns_safe_diagnostic(self, mock_yf_ticker):
        ticker = _make_mock_bank_ticker()
        ticker.balance_sheet.loc["Stockholders Equity", ticker.balance_sheet.columns[0]] = -1.0
        mock_yf_ticker.return_value = ticker

        result = value_financial(
            "JPM",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["JPM"]),
        )

        assert result.diagnostic_id is not None
        assert result.diagnostic_id in result.error
        assert result.signal == "unknown"

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_non_positive_current_income_returns_safe_diagnostic(self, mock_yf_ticker):
        ticker = _make_mock_bank_ticker()
        ticker.financials.loc["Net Income", ticker.financials.columns[0]] = 0.0
        mock_yf_ticker.return_value = ticker

        result = value_financial(
            "JPM",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["JPM"]),
        )

        assert result.diagnostic_id is not None
        assert result.diagnostic_id in result.error
        assert result.signal == "unknown"

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_tangible_book_is_unavailable_when_an_adjustment_is_missing(self, mock_yf_ticker):
        ticker = _make_mock_bank_ticker()
        ticker.balance_sheet = ticker.balance_sheet.drop(index="Goodwill")
        mock_yf_ticker.return_value = ticker
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055)

        result = value_financial("JPM", market, ValuationConfig(tickers=["JPM"]))

        assert result.tangible_book_per_share is None
        assert result.price_to_tangible_book is None
        assert any("Tangible book unavailable" in warning for warning in result.warnings)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_uses_diluted_shares(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_bank_ticker()
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["JPM"])
        result = value_financial("JPM", market, cfg)

        assert result.book_value_per_share == pytest.approx(96.77, abs=0.1)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_common_shareholder_net_income_zero_blocks_excess_return_model(self, mock_yf_ticker):
        ticker = _make_mock_bank_ticker()
        ticker.financials.loc["Net Income Common Stockholders"] = [0.0, 0.0, 0.0, 0.0]
        mock_yf_ticker.return_value = ticker
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["JPM"])

        result = value_financial("JPM", market, cfg)

        assert result.fair_value is None
        assert result.signal == "unknown"
        assert result.normalized_roe is None
        assert result.diagnostic_id is not None
        assert result.diagnostic_id in result.error
        assert any("Retention ratio unavailable" in w for w in result.warnings)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_terminal_value_does_not_invent_perpetual_excess_returns(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_bank_ticker()
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055)

        zero_growth = value_financial(
            "JPM",
            market,
            ValuationConfig(tickers=["JPM"], perpetual_growth_rate=0.0),
        )
        high_growth = value_financial(
            "JPM",
            market,
            ValuationConfig(tickers=["JPM"], perpetual_growth_rate=0.08),
        )

        assert zero_growth.fair_value == high_growth.fair_value
        assert any("no perpetual excess return" in warning for warning in zero_growth.warnings)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_fair_value_uses_exact_published_coe_and_model_inputs(self, mock_yf_ticker):
        ticker = _make_mock_bank_ticker()
        ticker.history.return_value = pd.DataFrame(
            {"Close": [485.84]},
            index=_recent_price_index(1),
        )
        mock_yf_ticker.return_value = ticker
        beta = ticker.info["beta"]
        market = MarketData(
            us_risk_free_rate=0.04,
            us_erp=(0.050049 - 0.04) / beta,
        )

        result = value_financial(
            "JPM",
            market,
            ValuationConfig(tickers=["JPM"], projection_years=50),
        )

        assert result.cost_of_equity == 0.05
        assert result.fair_value == 572.5
        assert result.price_to_fair_value == 0.849
        assert result.signal == "undervalued"

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_non_positive_projected_book_value_fails_closed(self, mock_yf_ticker):
        ticker = _make_mock_bank_ticker()
        ticker.balance_sheet.loc["Stockholders Equity", :] = [100.0] * 4
        ticker.financials.loc["Net Income", :] = [1.0, -1334.0, -1333.0, -1334.0]
        ticker.financials.loc["Diluted Average Shares", :] = [100.0] * 4
        ticker.info["sharesOutstanding"] = 100.0
        ticker.cashflow.loc["Cash Dividends Paid", :] = [0.0] * 4
        mock_yf_ticker.return_value = ticker

        result = value_financial(
            "JPM",
            MarketData(us_risk_free_rate=0.04, us_erp=0.05),
            ValuationConfig(tickers=["JPM"], projection_years=5),
        )

        assert result.error is not None
        assert result.diagnostic_id in result.error
        assert result.fair_value is None
        assert result.signal == "unknown"
        assert any("Projected book value becomes non-positive" in warning for warning in result.warnings)


def _make_mock_reit_ticker():
    t = MagicMock()
    t.info = {
        "longName": "Test REIT Inc",
        "currency": "USD",
        "financialCurrency": "USD",
        "beta": 0.8,
        "sharesOutstanding": 500_000_000,
        "sector": "Real Estate",
        "industry": "REIT—Diversified",
        "quoteType": "EQUITY",
        "priceToBook": 1.8,
    }
    hist = pd.DataFrame(
        {"Close": [55.0, 56.0, 54.0]},
        index=_recent_price_index(3),
    )
    t.history.return_value = hist

    dates = pd.to_datetime(["2024-12-31", "2023-12-31", "2022-12-31"])

    t.financials = pd.DataFrame(
        {
            "Net Income": [1e9, 950e6, 900e6],
            "Basic Average Shares": [500e6, 490e6, 480e6],
        },
        index=dates,
    ).T

    t.balance_sheet = pd.DataFrame(
        {
            "Stockholders Equity": [15e9, 14e9, 13e9],
            "Ordinary Shares Number": [500e6, 490e6, 480e6],
        },
        index=dates,
    ).T

    t.cashflow = pd.DataFrame(
        {
            "Depreciation And Amortization": [800e6, 750e6, 700e6],
            "Cash Dividends Paid": [-1.5e9, -1.4e9, -1.3e9],
        },
        index=dates,
    ).T

    t.dividends = pd.Series(0.7, index=_quarterly_dividend_index(3))

    return t


@pytest.mark.parametrize("provider_price", [0.004, 0.006])
@pytest.mark.parametrize("route", ["stock", "etf", "financial", "reit", "fii"])
def test_valuation_routes_preserve_positive_provider_price_precision(provider_price, route):
    market = MarketData(
        us_risk_free_rate=0.043,
        us_erp=0.055,
        br_country_risk=0.035,
        br_risk_free_rate=0.1325,
    )
    cfg = ValuationConfig(tickers=["SYN"])
    if route == "stock":
        ticker = _make_mock_stock_ticker()
    elif route == "financial":
        ticker = _make_mock_bank_ticker()
    elif route in {"reit", "fii"}:
        ticker = _make_mock_reit_ticker()
    else:
        ticker = MagicMock()
        ticker.info = {"longName": "Synthetic ETF", "currency": "USD", "quoteType": "ETF"}
    ticker.history.return_value = pd.DataFrame(
        {"Close": [provider_price]},
        index=_recent_price_index(1),
    )

    if route == "stock":
        result = value_stock("SYN", market, cfg, info=ticker.info, ticker_obj=ticker)
    elif route == "financial":
        result = value_financial("SYN", market, cfg, info=ticker.info, ticker_obj=ticker)
    elif route == "reit":
        result = value_reit("SYN", market, cfg, info=ticker.info, ticker_obj=ticker)
    elif route == "fii":
        result = value_fii("SYN11.SA", market, cfg, info=ticker.info, ticker_obj=ticker)
    else:
        result = value_etf("SYN", info=ticker.info, ticker_obj=ticker)

    assert result.error is None
    assert result.price == provider_price


@pytest.mark.parametrize("route", ["reit", "fii"])
def test_ddm_routes_preserve_published_dividend_precision_used_by_model(route):
    ticker = _make_mock_reit_ticker()
    market = MarketData(
        us_risk_free_rate=0.043,
        us_erp=0.055,
        br_country_risk=0.035,
        br_risk_free_rate=0.1325,
    )
    cfg = ValuationConfig(tickers=["SYN"])

    with patch("server.features.stock_selection.valuation.calculate_dividend_metrics", return_value=(0.004, 0.02)):
        result = (
            value_reit("SYN", market, cfg, info=ticker.info, ticker_obj=ticker)
            if route == "reit"
            else value_fii("SYN11.SA", market, cfg, info=ticker.info, ticker_obj=ticker)
        )

    assert result.error is None
    assert result.annual_dividend == 0.004
    assert result.fair_value is not None


class TestYahooAnnualReportAge:
    def _value(self, ticker, newest_report):
        for frame in (ticker.financials, ticker.balance_sheet, ticker.cashflow):
            frame.columns = pd.to_datetime([fiscal_year_end(newest_report + age) for age in range(3)])
        ticker.get_dividends.return_value = ticker.dividends
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, fetched_at=datetime.now(UTC).isoformat())
        with (
            patch("yfinance.Ticker", return_value=ticker),
            patch("server.features.stock_selection.valuation.fetch_market_data", return_value=market),
        ):
            return ValuationEngine().run(ValuationConfig(tickers=["TEST"]))["results"][0]

    @pytest.mark.parametrize(("newest_report", "valued"), [(0, True), (4, False)], ids=["current", "old"])
    def test_a_stock_needs_a_current_annual_report(self, newest_report, valued):
        row = self._value(_make_mock_stock_ticker(), newest_report)

        assert (row["error"] is None, row["fair_value"] is not None) == (valued, valued)

    def test_a_reit_keeps_its_cash_dividend_model_and_loses_its_statement_diagnostics(self):
        row = self._value(_make_mock_reit_ticker(), 4)

        assert row["error"] is None
        assert row["price"] == 54.0
        assert row["fair_value"] > 0
        assert (row["earnings_plus_da_per_share"], row["p_earnings_plus_da"]) == (None, None)


@pytest.mark.parametrize(
    ("period_end", "last_current_day"),
    [
        ("2024-12-31", date(2026, 5, 31)),
        ("2024-02-29", date(2025, 7, 31)),
        ("2024-09-28", date(2026, 2, 28)),
        ("2024-06-15", date(2025, 11, 15)),
    ],
)
def test_an_annual_report_is_current_through_the_seventeenth_month(monkeypatch, period_end, last_current_day):
    def is_current_on(day):
        class FixedClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(day.year, day.month, day.day, 23, 59, tzinfo=tz)

        monkeypatch.setattr(financial_periods, "datetime", FixedClock)
        return annual_report_is_current(pd.Timestamp(period_end))

    assert is_current_on(last_current_day)
    assert not is_current_on(last_current_day + timedelta(days=1))


class TestValueREITIntegration:
    def test_currency_mismatch_preserves_ddm_but_suppresses_statement_diagnostics(self):
        ticker = _make_mock_reit_ticker()
        ticker.info["financialCurrency"] = "EUR"

        result = value_reit(
            "O",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["O"]),
            info=ticker.info,
            ticker_obj=ticker,
        )

        assert result.error is None
        assert result.fair_value is not None
        assert result.statement_currency == "EUR"
        assert result.price_to_book is None
        assert result.earnings_plus_da_per_share is None
        assert result.p_earnings_plus_da is None
        assert any("statement and price currencies" in warning for warning in result.warnings)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_end_to_end(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_reit_ticker()
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["O"])
        result = value_reit("O", market, cfg)

        assert result.error is None
        assert result.type == "reit"
        assert result.model == "ddm"
        assert result.price == 54.0
        assert result.fair_value is not None
        assert result.fair_value > 0
        assert result.dividend_yield is not None
        assert result.signal in ("undervalued", "overvalued", "fair")

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_late_statement_failure_discards_calculated_valuation(self, mock_yf_ticker):
        class ExplodingFrame:
            @property
            def empty(self):
                raise RuntimeError("synthetic late statement failure")

        ticker = _make_mock_reit_ticker()
        ticker.financials = ExplodingFrame()
        mock_yf_ticker.return_value = ticker

        result = value_reit(
            "O",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["O"]),
        )

        assert result.error is not None
        assert result.signal == "unknown"
        assert result.price is None
        assert result.fair_value is None
        assert result.price_to_fair_value is None
        assert result.data_provenance is None

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_ni_plus_da_proxy_uses_aligned_fiscal_shares_not_current_shares(self, mock_yf_ticker):
        ticker = _make_mock_reit_ticker()
        ticker.info["sharesOutstanding"] = 1_000_000_000
        mock_yf_ticker.return_value = ticker
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["O"])
        result = value_reit("O", market, cfg)

        assert result.ffo_per_share == 3.60
        assert result.p_ffo == 15.0

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_missing_fiscal_shares_preserves_ddm_and_omits_optional_proxy(self, mock_yf_ticker):
        ticker = _make_mock_reit_ticker()
        ticker.financials = ticker.financials.drop(index="Basic Average Shares")
        ticker.balance_sheet = ticker.balance_sheet.drop(index="Ordinary Shares Number")
        mock_yf_ticker.return_value = ticker

        result = value_reit(
            "O",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["O"]),
        )

        assert result.error is None
        assert result.fair_value is not None
        assert result.signal in {"undervalued", "overvalued", "fair"}
        assert result.earnings_plus_da_per_share is None
        assert result.p_earnings_plus_da is None
        assert any("fiscal share-count basis" in warning for warning in result.warnings)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_ni_plus_da_proxy_falls_back_to_complete_fiscal_ordinary_shares(self, mock_yf_ticker):
        ticker = _make_mock_reit_ticker()
        ticker.financials = ticker.financials.drop(index="Basic Average Shares")
        ticker.balance_sheet.loc["Ordinary Shares Number", ticker.balance_sheet.columns[0]] = 450e6
        mock_yf_ticker.return_value = ticker

        result = value_reit(
            "O",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["O"]),
        )

        assert result.earnings_plus_da_per_share == 4.0
        assert result.p_earnings_plus_da == 13.5

    @pytest.mark.parametrize("preferred", [0.0, float("nan")])
    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_ni_plus_da_proxy_never_splices_invalid_preferred_shares(
        self,
        mock_yf_ticker,
        preferred,
    ):
        ticker = _make_mock_reit_ticker()
        ticker.financials.loc["Basic Average Shares", ticker.financials.columns[0]] = preferred
        ticker.balance_sheet.loc["Ordinary Shares Number", ticker.balance_sheet.columns[0]] = 450e6
        mock_yf_ticker.return_value = ticker

        result = value_reit(
            "O",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["O"]),
        )

        if math.isfinite(preferred):
            assert result.earnings_plus_da_per_share is None
            assert any("positive fiscal share-count basis" in warning for warning in result.warnings)
        else:
            assert result.earnings_plus_da_per_share == 4.0
            assert result.p_earnings_plus_da == 13.5

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_missing_dividends_return_safe_diagnostic(self, mock_yf_ticker):
        ticker = _make_mock_reit_ticker()
        ticker.dividends = pd.Series(dtype=float)
        mock_yf_ticker.return_value = ticker

        result = value_reit(
            "O",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["O"]),
        )

        assert result.diagnostic_id is not None
        assert result.diagnostic_id in result.error
        assert result.signal == "unknown"

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_ni_plus_da_proxy_does_not_invent_missing_depreciation(self, mock_yf_ticker):
        ticker = _make_mock_reit_ticker()
        ticker.cashflow = ticker.cashflow.drop(index="Depreciation And Amortization")
        mock_yf_ticker.return_value = ticker

        result = value_reit(
            "O",
            MarketData(us_risk_free_rate=0.043, us_erp=0.055),
            ValuationConfig(tickers=["O"]),
        )

        assert result.earnings_plus_da_per_share is None
        assert result.p_earnings_plus_da is None
        assert any("proxy unavailable" in warning for warning in result.warnings)

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_scenarios_populate_when_enabled(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_reit_ticker()
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["O"], scenarios_enabled=True)
        result = value_reit("O", market, cfg)

        assert result.fair_value is not None
        assert result.fair_value_bear is not None
        assert result.fair_value_bull is not None
        assert result.pfv_bear is not None
        assert result.pfv_bull is not None
        assert result.fair_value_bear < result.fair_value < result.fair_value_bull

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_scenarios_skipped_when_disabled(self, mock_yf_ticker):
        mock_yf_ticker.return_value = _make_mock_reit_ticker()
        market = MarketData(us_risk_free_rate=0.043, us_erp=0.055, br_country_risk=0.035, br_risk_free_rate=0.1325)
        cfg = ValuationConfig(tickers=["O"], scenarios_enabled=False)
        result = value_reit("O", market, cfg)

        assert result.fair_value is not None
        assert result.fair_value_bear is None
        assert result.fair_value_bull is None


class TestRoutingIntegration:
    def test_stock_routes_to_stock(self):
        info = {"sector": "Technology", "industry": "Software", "quoteType": "EQUITY"}
        assert detect_asset_type("AAPL", info=info) == "stock"


class TestNaNBetaHandling:
    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_nan_beta_rejects_stock_valuation(self, mock_yf_ticker):
        mock_t = _make_mock_stock_ticker()
        mock_t.info["beta"] = float("nan")
        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["TEST"])
        result = value_stock("TEST", market, cfg)

        assert result.beta is None
        assert result.fair_value is None
        assert result.signal == "unknown"
        assert result.diagnostic_id is not None
        assert result.diagnostic_id in result.error

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_nan_beta_rejects_financial_valuation(self, mock_yf_ticker):
        mock_t = _make_mock_bank_ticker()
        mock_t.info["beta"] = float("nan")
        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["JPM"])
        result = value_financial("JPM", market, cfg)

        assert result.beta is None
        assert result.fair_value is None
        assert result.signal == "unknown"
        assert result.diagnostic_id is not None

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_nan_beta_rejects_reit_valuation(self, mock_yf_ticker):
        mock_t = _make_mock_reit_ticker()
        mock_t.info["beta"] = float("nan")
        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["O"])
        result = value_reit("O", market, cfg)

        assert result.beta is None
        assert result.fair_value is None
        assert result.signal == "unknown"
        assert result.diagnostic_id is not None

    @patch("server.features.stock_selection.valuation.yf.Ticker")
    def test_none_beta_rejects_valuation(self, mock_yf_ticker):
        mock_t = _make_mock_stock_ticker()
        mock_t.info["beta"] = None
        mock_yf_ticker.return_value = mock_t
        market = MarketData(
            us_risk_free_rate=0.043,
            us_erp=0.055,
            br_country_risk=0.035,
            br_risk_free_rate=0.1325,
        )
        cfg = ValuationConfig(tickers=["TEST"])
        result = value_stock("TEST", market, cfg)

        assert result.beta is None
        assert result.fair_value is None
        assert result.signal == "unknown"
        assert result.diagnostic_id is not None


class TestDamodaranCachePaths:
    def test_download_cached_creates_subdirectory(self, tmp_path):
        target = tmp_path / "cache" / "damodaran" / "test.xlsx"
        assert not target.parent.exists()

        with patch("server.features.stock_selection.valuation.requests.get") as mock_get:
            mock_get.return_value = MagicMock(status_code=200, content=b"fake data")
            mock_get.return_value.raise_for_status = MagicMock()
            result = _download_cached("https://example.com/test.xlsx", str(target))

        assert result == str(target)
        assert target.exists()
        assert target.read_bytes() == b"fake data"
        assert target.parent.name == "damodaran"

    def test_download_cached_returns_fresh_file(self, tmp_path):
        target = tmp_path / "cache" / "damodaran" / "test.xlsx"
        target.parent.mkdir(parents=True)
        target.write_bytes(b"cached data")

        with patch("server.features.stock_selection.valuation.requests.get") as mock_get:
            result = _download_cached("https://example.com/test.xlsx", str(target))
            mock_get.assert_not_called()

        assert result == str(target)


class TestPEHistoryBand:
    @staticmethod
    def _income_df(years_with_ni_shares: list[tuple[int, float, float]]) -> pd.DataFrame:
        cols = [pd.Timestamp(year=y, month=12, day=31) for y, _, _ in years_with_ni_shares]
        ni = [ni for _, ni, _ in years_with_ni_shares]
        sh = [s for _, _, s in years_with_ni_shares]
        return pd.DataFrame(
            {col: [ni[i], sh[i]] for i, col in enumerate(cols)},
            index=["Net Income", "Diluted Average Shares"],
        )

    @staticmethod
    def _yec(years_to_close: dict[int, float]) -> pd.Series:
        idx = pd.DatetimeIndex([pd.Timestamp(year=y, month=12, day=31) for y in years_to_close])
        return pd.Series(list(years_to_close.values()), index=idx)

    def test_basic_5yr_band(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df(
            [
                (2019, 5_000_000_000, 1_000_000_000),
                (2020, 5_000_000_000, 1_000_000_000),
                (2021, 5_000_000_000, 1_000_000_000),
                (2022, 5_000_000_000, 1_000_000_000),
                (2023, 5_000_000_000, 1_000_000_000),
            ]
        )
        yec = self._yec({2019: 50.0, 2020: 75.0, 2021: 100.0, 2022: 125.0, 2023: 150.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=22.0)

        assert result is not None
        assert sorted(result["values"]) == [10.0, 15.0, 20.0, 25.0, 30.0]
        assert result["median"] == 20.0
        assert 0.5 <= result["current_percentile"] <= 0.7

    def test_sparse_preferred_share_alias_cannot_shadow_complete_recent_fallback(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        periods = pd.to_datetime(["2025-12-31", "2024-12-31", "2023-12-31", "2022-12-31", "2021-12-31", "2020-12-31"])
        income = pd.DataFrame(
            {
                period: [
                    5_000_000_000,
                    np.nan if index < 3 else 1_000_000_000,
                    1_000_000_000,
                ]
                for index, period in enumerate(periods)
            },
            index=["Net Income", "Diluted Average Shares", "Basic Average Shares"],
        )
        recent_closes = pd.Series(
            [100.0, 125.0, 150.0],
            index=pd.to_datetime(["2023-12-29", "2024-12-31", "2025-12-31"]),
        )

        result = _compute_pe_history_from_data(income, recent_closes, current_pe=25.0)

        assert result is not None
        assert result["values"] == [20.0, 25.0, 30.0]

    def test_pe_alias_pair_requires_three_common_price_matched_periods(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        periods = pd.to_datetime(["2025-12-31", "2024-12-31", "2023-12-31", "2022-12-31", "2021-12-31"])
        income = pd.DataFrame(
            {
                period: [
                    5_000_000_000 if index < 3 else np.nan,
                    5_000_000_000,
                    1_000_000_000 if index >= 2 else np.nan,
                    1_000_000_000,
                ]
                for index, period in enumerate(periods)
            },
            index=[
                "Net Income Common Stockholders",
                "Net Income",
                "Diluted Average Shares",
                "Basic Average Shares",
            ],
        )
        closes = pd.Series(
            [150.0, 125.0, 100.0, 175.0, 200.0],
            index=periods,
        )

        result = _compute_pe_history_from_data(income, closes, current_pe=25.0)

        assert result is not None
        assert result["values"] == [20.0, 25.0, 30.0]

    def test_non_december_fiscal_periods_use_exact_fiscal_close_not_calendar_year_end(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        fiscal_periods = pd.to_datetime(["2021-06-30", "2022-06-30", "2023-06-30"])
        income = pd.DataFrame(
            {period: [5e9, 1e9] for period in fiscal_periods},
            index=["Net Income", "Diluted Average Shares"],
        )
        prices = pd.Series(
            [50.0, 100.0, 75.0, 150.0, 100.0, 200.0],
            index=pd.to_datetime(
                [
                    "2021-06-30",
                    "2021-12-31",
                    "2022-06-30",
                    "2022-12-30",
                    "2023-06-30",
                    "2023-12-29",
                ]
            ),
        )

        result = _compute_pe_history_from_data(income, prices, current_pe=20.0)

        assert result is not None
        assert result["values"] == [10.0, 15.0, 20.0]

    def test_fiscal_close_allows_market_weekend_within_seven_days(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        periods = pd.to_datetime(["2021-07-04", "2022-07-04", "2023-07-04"])
        income = pd.DataFrame(
            {period: [5e9, 1e9] for period in periods},
            index=["Net Income", "Diluted Average Shares"],
        )
        prices = pd.Series(
            [50.0, 75.0, 100.0],
            index=pd.to_datetime(["2021-07-02", "2022-07-01", "2023-07-03"]),
        )

        result = _compute_pe_history_from_data(income, prices, current_pe=20.0)

        assert result is not None
        assert result["values"] == [10.0, 15.0, 20.0]

    def test_fiscal_close_older_than_seven_days_is_unavailable(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df([(2021, 5e9, 1e9), (2022, 5e9, 1e9), (2023, 5e9, 1e9)])
        stale_prices = pd.Series(
            [50.0, 75.0, 100.0],
            index=pd.to_datetime(["2021-12-23", "2022-12-23", "2023-12-23"]),
        )

        assert _compute_pe_history_from_data(income, stale_prices, current_pe=20.0) is None

    def test_fiscal_history_keeps_only_latest_five_periods(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df([(year, 5e9, 1e9) for year in range(2018, 2024)])
        prices = self._yec({year: float((year - 2017) * 5) for year in range(2018, 2024)})

        result = _compute_pe_history_from_data(income, prices, current_pe=6.0)

        assert result is not None
        assert result["values"] == [2.0, 3.0, 4.0, 5.0, 6.0]

    def test_timezone_aware_close_keeps_provider_calendar_date(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df([(2021, 5e9, 1e9), (2022, 5e9, 1e9), (2023, 5e9, 1e9)])
        prices = pd.Series(
            [50.0, 75.0, 100.0],
            index=pd.DatetimeIndex(
                ["2021-12-31 00:00:00-05:00", "2022-12-31 00:00:00-05:00", "2023-12-31 00:00:00-05:00"]
            ),
        )

        result = _compute_pe_history_from_data(income, prices, current_pe=20.0)

        assert result is not None
        assert result["values"] == [10.0, 15.0, 20.0]

    def test_loss_year_skipped(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df(
            [
                (2020, 5e9, 1e9),
                (2021, -2e9, 1e9),
                (2022, 5e9, 1e9),
                (2023, 5e9, 1e9),
            ]
        )
        yec = self._yec({2020: 50.0, 2021: 60.0, 2022: 100.0, 2023: 150.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=20.0)
        assert result is not None
        assert len(result["values"]) == 3
        assert sorted(result["values"]) == [10.0, 20.0, 30.0]

    def test_common_shareholder_zero_skips_pe_year(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df(
            [
                (2020, 5e9, 1e9),
                (2021, 5e9, 1e9),
                (2022, 5e9, 1e9),
                (2023, 5e9, 1e9),
            ]
        )
        income.loc["Net Income Common Stockholders"] = [5e9, 0.0, 5e9, 5e9]
        yec = self._yec({2020: 50.0, 2021: 60.0, 2022: 100.0, 2023: 150.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=20.0)

        assert result is not None
        assert result["values"] == [10.0, 20.0, 30.0]

    def test_returns_none_below_3_years(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df([(2022, 5e9, 1e9), (2023, 5e9, 1e9)])
        yec = self._yec({2022: 100.0, 2023: 150.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=20.0)
        assert result is None

    def test_current_shares_do_not_manufacture_historical_pe(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        cols = [pd.Timestamp(year=y, month=12, day=31) for y in (2021, 2022, 2023)]
        income = pd.DataFrame(
            {col: [5e9] for col in cols},
            index=["Net Income"],
        )
        yec = self._yec({2021: 100.0, 2022: 100.0, 2023: 100.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=15.0)
        assert result is None

    def test_missing_fiscal_shares_omit_only_the_unmatched_period(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df(
            [
                (2020, 5e9, 1e9),
                (2021, 5e9, 1e9),
                (2022, 5e9, 1e9),
                (2023, 5e9, 1e9),
            ]
        )
        income.loc["Diluted Average Shares", pd.Timestamp("2021-12-31")] = np.nan
        yec = self._yec({2020: 50.0, 2021: 75.0, 2022: 100.0, 2023: 150.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=20.0)

        assert result is not None
        assert result["values"] == [10.0, 20.0, 30.0]

    def test_extreme_pe_filtered(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df(
            [
                (2020, 5e9, 1e9),
                (2021, 5e9, 1e9),
                (2022, 1, 1e9),
                (2023, 5e9, 1e9),
            ]
        )
        yec = self._yec({2020: 100.0, 2021: 100.0, 2022: 100.0, 2023: 100.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=20.0)
        assert result is not None
        assert all(v == 20.0 for v in result["values"])
        assert len(result["values"]) == 3

    def test_percentile_clamped_at_extremes(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df([(y, 5e9, 1e9) for y in (2019, 2020, 2021, 2022, 2023)])
        yec = self._yec({2019: 50.0, 2020: 75.0, 2021: 100.0, 2022: 125.0, 2023: 150.0})

        cheap = _compute_pe_history_from_data(income, yec, current_pe=5.0)
        assert cheap["current_percentile"] == 0.0

        rich = _compute_pe_history_from_data(income, yec, current_pe=50.0)
        assert rich["current_percentile"] == 1.0

    def test_extreme_current_pe_is_not_published_as_history_context(self):
        from server.features.stock_selection.valuation import _compute_pe_history_from_data

        income = self._income_df([(year, 5e9, 1e9) for year in (2021, 2022, 2023)])
        yec = self._yec({2021: 50.0, 2022: 100.0, 2023: 150.0})

        result = _compute_pe_history_from_data(income, yec, current_pe=1000.01)

        assert result["current"] is None
        assert result["current_percentile"] is None
