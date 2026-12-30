import json
from datetime import datetime, timezone
from unittest.mock import patch

import pandas as pd
import pytest

from server.features.stock_selection.index_constituents import (
    _cache_path,
    _index_cache_payload,
    _index_payload_sha256,
    _valid_index_universe,
    _validated_cache_envelope,
    _write_cached_index,
    fetch_nasdaq100,
    fetch_sp500,
    get_fii_manager_artifact,
    get_fii_managers,
    get_index_provenance,
    validate_fii_manager_universe_evidence,
    validate_index_universe_evidence,
)


def _complete_tickers(index_name: str) -> list[str]:
    if index_name == "sp500":
        return ["AAPL", "BRK.B", "GOOGL", "MSFT", *[f"SP{i:03d}" for i in range(496)]]
    return ["AAPL", "MSFT", *[f"NQ{i:03d}" for i in range(98)]]


def _complete_table(index_name: str, *, extra_values: list[object] | None = None) -> pd.DataFrame:
    tickers: list[object] = list(_complete_tickers(index_name))
    if index_name == "sp500":
        columns = {"Symbol": tickers, "Security": tickers, "GICS Sector": ["Synthetic"] * len(tickers)}
    else:
        columns = {"Ticker": tickers, "Company": tickers, "GICS Sector": ["Synthetic"] * len(tickers)}
    table = pd.DataFrame(columns)
    if extra_values:
        ticker_column = "Symbol" if index_name == "sp500" else "Ticker"
        extra = pd.DataFrame(
            {
                column: extra_values if column == ticker_column else ["Synthetic"] * len(extra_values)
                for column in table.columns
            }
        )
        table = pd.concat([table, extra], ignore_index=True)
    return table


@pytest.mark.parametrize(
    ("index_name", "count", "expected"),
    [
        ("sp500", 499, False),
        ("sp500", 500, True),
        ("sp500", 550, True),
        ("sp500", 551, False),
        ("nasdaq100", 99, False),
        ("nasdaq100", 100, True),
        ("nasdaq100", 110, True),
        ("nasdaq100", 111, False),
    ],
)
def test_index_membership_bounds_include_exact_endpoints(index_name, count, expected):
    tickers = [f"X{position:04d}" for position in range(count)]

    assert _valid_index_universe(index_name, tickers) is expected


class TestFiiManagers:
    def test_all_managers_present(self):
        managers = get_fii_managers()
        assert "Patria" in managers
        assert "Kinea" in managers
        assert "Vinci" in managers
        assert "XP" in managers

    def test_all_tickers_end_with_11(self):
        managers = get_fii_managers()
        for name, tickers in managers.items():
            for t in tickers:
                assert t.endswith("11"), f"{t} from {name} doesn't end with '11'"

    def test_artifact_binds_exact_normalized_membership(self):
        artifact = get_fii_manager_artifact()
        evidence = {
            **artifact["provenance"],
            "managers": artifact["managers"],
            "selected_managers": ["Kinea"],
        }

        assert validate_fii_manager_universe_evidence(evidence)
        assert artifact["provenance"]["manager_count"] == len(artifact["managers"])
        assert artifact["provenance"]["membership_count"] == sum(
            len(tickers) for tickers in artifact["managers"].values()
        )

        tampered = json.loads(json.dumps(evidence))
        tampered["managers"]["Kinea"].append("FAKE11")
        tampered["managers"]["Kinea"].sort()
        tampered["membership_count"] += 1
        assert not validate_fii_manager_universe_evidence(tampered)


class TestFetchSP500:
    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_preserves_provider_neutral_class_share_identity(self, mock_read_html, _mock_fetch_html, tmp_path):
        table = _complete_table("sp500")
        table.loc[table["Symbol"] == "SP000", "Symbol"] = "BF.B"
        mock_read_html.return_value = [table]

        tickers = fetch_sp500(str(tmp_path))

        assert "BRK.B" in tickers
        assert "BF.B" in tickers
        assert "BRK-B" not in tickers
        assert "BF-B" not in tickers

    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_caches_result(self, mock_read_html, _mock_fetch_html, tmp_path):
        mock_df = _complete_table("sp500")
        mock_read_html.return_value = [mock_df]

        tickers1 = fetch_sp500(str(tmp_path))
        assert mock_read_html.call_count == 1

        tickers2 = fetch_sp500(str(tmp_path))
        assert mock_read_html.call_count == 1
        assert tickers1 == tickers2

    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_drops_nan_symbol_rows(self, mock_read_html, _mock_fetch_html, tmp_path):
        mock_read_html.return_value = [_complete_table("sp500", extra_values=[None, ""])]

        tickers = fetch_sp500(str(tmp_path))

        assert tickers == _complete_tickers("sp500")

    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_rejects_duplicate_source_symbol_instead_of_repairing_it(self, mock_read_html, _mock_fetch_html, tmp_path):
        mock_read_html.return_value = [_complete_table("sp500", extra_values=["AAPL"])]

        with pytest.raises(ValueError, match="duplicate ticker"):
            fetch_sp500(str(tmp_path))

    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_rejects_undersized_or_misidentified_table(self, mock_read_html, _mock_fetch_html, tmp_path):
        mock_read_html.return_value = [
            pd.DataFrame({"Symbol": ["AAPL"], "Security": ["Apple"], "GICS Sector": ["Technology"]})
        ]

        with pytest.raises(ValueError, match="outside the supported complete range"):
            fetch_sp500(str(tmp_path))

    @patch("server.features.stock_selection.index_constituents._fetch_html", side_effect=RuntimeError("wiki down"))
    def test_rejects_malformed_fresh_cache(self, _mock_fetch, tmp_path):
        path = _cache_path(str(tmp_path), "sp500")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(["AAPL", "../../private"]))

        with pytest.raises(RuntimeError, match="wiki down"):
            fetch_sp500(str(tmp_path))

    def test_provenance_identifies_fresh_cache_artifact(self, tmp_path):
        tickers = _complete_tickers("sp500")
        _write_cached_index(str(tmp_path), "sp500", tickers)

        provenance = get_index_provenance(str(tmp_path), "sp500", tickers)

        assert provenance["schema_version"] == 2
        assert provenance["index"] == "sp500"
        assert provenance["status"] == "observed"
        assert provenance["source"].startswith("https://")
        assert provenance["parser_version"] == "wikipedia-constituent-table-v5"
        assert provenance["cache_ttl_hours"] == 24
        assert provenance["membership_count"] == 500
        assert len(provenance["artifact_sha256"]) == 64
        assert provenance["fetched_at"].endswith("+00:00")

    def test_rejects_membership_tampering_without_matching_digest(self, tmp_path):
        _write_cached_index(str(tmp_path), "sp500", _complete_tickers("sp500"))
        path = _cache_path(str(tmp_path), "sp500")
        envelope = json.loads(path.read_text())
        envelope["tickers"][0] = "TAMPERED"
        path.write_text(json.dumps(envelope))

        with pytest.raises(RuntimeError, match="missing or invalid"):
            get_index_provenance(str(tmp_path), "sp500")

    def test_rejects_cross_index_cache_substitution(self, tmp_path):
        _write_cached_index(str(tmp_path), "sp500", _complete_tickers("sp500"))
        source = _cache_path(str(tmp_path), "sp500")
        target = _cache_path(str(tmp_path), "nasdaq100")
        target.write_bytes(source.read_bytes())

        with pytest.raises(RuntimeError, match="missing or invalid"):
            get_index_provenance(str(tmp_path), "nasdaq100")

    def test_rejects_digest_correct_undersized_cache_and_evidence(self, tmp_path):
        with pytest.raises(ValueError, match="invalid index universe"):
            _write_cached_index(str(tmp_path), "sp500", ["AAPL"])

        payload = _index_cache_payload("sp500", ["AAPL"], datetime.now(timezone.utc).isoformat())
        envelope = {**payload, "artifact_sha256": _index_payload_sha256(payload)}
        assert _validated_cache_envelope(envelope, "sp500") is None
        assert not validate_index_universe_evidence({**envelope, "status": "observed", "membership_count": 1})

    def test_rejects_complete_universe_with_non_executable_ticker_grammar(self, tmp_path):
        tickers = [*_complete_tickers("sp500")[:-1], "BAD="]

        with pytest.raises(ValueError, match="invalid index universe"):
            _write_cached_index(str(tmp_path), "sp500", tickers)

    def test_rejects_legacy_schema_v1_cache_and_evidence(self, tmp_path):
        tickers = _complete_tickers("sp500")
        payload = {
            **_index_cache_payload("sp500", tickers, datetime.now(timezone.utc).isoformat()),
            "schema_version": 1,
            "parser_version": "wikipedia-constituent-table-v1",
        }
        envelope = {**payload, "artifact_sha256": _index_payload_sha256(payload)}

        assert _validated_cache_envelope(envelope, "sp500") is None
        assert not validate_index_universe_evidence(
            {**envelope, "status": "observed", "membership_count": len(tickers)}
        )


class TestFetchNasdaq100:
    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_raises_if_no_ticker_column(self, mock_read_html, _mock_fetch_html, tmp_path):
        mock_read_html.return_value = [pd.DataFrame({"Company": ["Apple"], "Symbol": ["AAPL"]})]
        with pytest.raises(ValueError, match="complete nasdaq100 constituent table"):
            fetch_nasdaq100(str(tmp_path))

    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_drops_nan_ticker_rows(self, mock_read_html, _mock_fetch_html, tmp_path):
        other_table = pd.DataFrame({"Company": ["Apple"], "Date": ["2020"]})
        target_table = _complete_table("nasdaq100", extra_values=[None])
        mock_read_html.return_value = [other_table, target_table]

        assert fetch_nasdaq100(str(tmp_path)) == _complete_tickers("nasdaq100")

    @patch("server.features.stock_selection.index_constituents._fetch_html", return_value="")
    @patch("server.features.stock_selection.index_constituents.pd.read_html")
    def test_rejects_undersized_constituent_table(self, mock_read_html, _mock_fetch_html, tmp_path):
        mock_read_html.return_value = [
            pd.DataFrame({"Ticker": ["AAPL"], "Company": ["Apple"], "GICS Sector": ["Technology"]})
        ]

        with pytest.raises(ValueError, match="outside the supported complete range"):
            fetch_nasdaq100(str(tmp_path))
