from __future__ import annotations

import datetime as dt
import json

from tools import check_vulns as cv

TODAY = dt.date(2026, 6, 9)


def _osv(*rows):
    packages = []
    for r in rows:
        vid, eco, pkg, ver = r[:4]
        aliases = r[4] if len(r) > 4 else []
        packages.append(
            {
                "package": {"ecosystem": eco, "name": pkg, "version": ver},
                "vulnerabilities": [{"id": vid, "aliases": aliases}],
            }
        )
    return {"results": [{"source": {"path": "src-tauri/Cargo.lock"}, "packages": packages}]}


def _allow(*rows):
    return [
        {"id": vid, "ecosystem": eco, "package": pkg, "version": ver, "reason": "x", "review_by": "2026-12-01"}
        for vid, eco, pkg, ver in rows
    ]


def test_baseline_match_passes():
    found = cv.parse_osv(_osv(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5")))
    allow = _allow(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5"))
    v = cv.evaluate(found, allow, TODAY)
    assert v["ok"] and not v["new"] and not v["disappeared"]


def test_new_finding_fails():
    found = cv.parse_osv(_osv(("CVE-2026-9999", "PyPI", "evilpkg", "1.0.0")))
    v = cv.evaluate(found, [], TODAY)
    assert not v["ok"]
    assert v["new"] == [("CVE-2026-9999", "PyPI", "evilpkg", "1.0.0")]


def test_disappeared_allowlist_entry_fails():
    v = cv.evaluate([], _allow(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5")), TODAY)
    assert not v["ok"] and v["disappeared"]


def test_expired_review_by_fails():
    found = cv.parse_osv(_osv(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5")))
    allow = [
        {
            "id": "RUSTSEC-2024-0429",
            "ecosystem": "crates.io",
            "package": "glib",
            "version": "0.18.5",
            "reason": "x",
            "review_by": "2026-01-01",
        }
    ]
    v = cv.evaluate(found, allow, TODAY)
    assert not v["ok"] and v["expired"]


def test_undated_or_malformed_review_fails():
    found = cv.parse_osv(_osv(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5")))
    allow = [
        {"id": "RUSTSEC-2024-0429", "ecosystem": "crates.io", "package": "glib", "version": "0.18.5", "reason": "x"}
    ]
    v = cv.evaluate(found, allow, TODAY)
    assert not v["ok"] and v["undated"]


def test_placeholder_or_empty_reason_fails():
    found = cv.parse_osv(_osv(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5")))
    base = {
        "id": "RUSTSEC-2024-0429",
        "ecosystem": "crates.io",
        "package": "glib",
        "version": "0.18.5",
        "review_by": "2026-12-01",
    }

    for reason in (
        "",
        "   ",
        cv._PLACEHOLDER + " with detail",
        "placeholder",
        "TBD",
        "n/a",
    ):
        v = cv.evaluate(found, [{**base, "reason": reason}], TODAY)
        assert not v["ok"] and v["unreviewed"]


def test_cmd_check_rejects_placeholder_reason(tmp_path):
    osv = tmp_path / "osv.json"
    allow_file = tmp_path / "allow.json"
    osv.write_text(
        json.dumps(_osv(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5"))),
        encoding="utf-8",
    )
    allow_file.write_text(
        json.dumps(
            {
                "allow": [
                    {
                        "id": "RUSTSEC-2024-0429",
                        "ecosystem": "crates.io",
                        "package": "glib",
                        "version": "0.18.5",
                        "source": "src-tauri/Cargo.lock",
                        "reason": cv._PLACEHOLDER,
                        "review_by": "2026-12-01",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    class A:
        osv_json, allowlist, today = str(osv), str(allow_file), "2026-06-09"

    assert cv.cmd_check(A()) == 1


def test_aliases_are_expanded_to_distinct_findings():
    found = cv.parse_osv(
        _osv(
            ("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5", ["GHSA-wrw7-89jp-8q8g"]),
        )
    )
    ids = {f["id"] for f in found}
    assert ids == {"RUSTSEC-2024-0429", "GHSA-wrw7-89jp-8q8g"}


def test_update_rebaselines_preserving_reason(tmp_path):
    path = tmp_path / "allow.json"
    path.write_text(
        json.dumps({"_README": "x", "allow": _allow(("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5"))}),
        encoding="utf-8",
    )
    osv = tmp_path / "osv.json"
    osv.write_text(
        json.dumps(
            _osv(
                ("RUSTSEC-2024-0429", "crates.io", "glib", "0.18.5"),
                ("RUSTSEC-2026-0097", "crates.io", "rand", "0.7.3"),
            )
        ),
        encoding="utf-8",
    )

    class A:
        osv_json, allowlist, today, update = str(osv), str(path), "2026-06-09", True

    assert cv.cmd_update(A()) == 0
    out = {(_a["id"], _a["package"]): _a for _a in json.loads(path.read_text())["allow"]}
    assert out[("RUSTSEC-2024-0429", "glib")]["reason"] == "x"
    assert out[("RUSTSEC-2026-0097", "rand")]["reason"].startswith("TODO")
