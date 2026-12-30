from __future__ import annotations

import datetime as dt
import json

import pytest

from tools import check_semgrep as cs

TODAY = dt.date(2026, 6, 9)


def _result(
    rule: str,
    path: str,
    *,
    line: int = 1,
    end_line: int | None = None,
    message: str = "audit",
    fp=None,
    start_offset: int | None = None,
    end_offset: int | None = None,
):
    extra = {"severity": "WARNING", "message": message}
    if fp is not None:
        extra["fingerprint"] = fp
    result = {
        "check_id": f"python.lang.security.audit.{rule}.{rule}",
        "path": path,
        "start": {"line": line},
        "end": {"line": end_line or line},
        "extra": extra,
    }
    if start_offset is not None:
        result["start"]["offset"] = start_offset
    if end_offset is not None:
        result["end"]["offset"] = end_offset
    return result


def _report(*rows):
    return {"results": list(rows)}


def _source_results(source: str, *, reverse: bool = False, fp="requires login"):
    token = "dangerous(value)"
    offsets = []
    cursor = 0
    while (offset := source.find(token, cursor)) >= 0:
        offsets.append(offset)
        cursor = offset + len(token)
    rows = [
        _result(
            "eval-detected",
            "server/api.py",
            line=source.count("\n", 0, offset) + 1,
            fp=fp,
            start_offset=offset,
            end_offset=offset + len(token),
        )
        for offset in offsets
    ]
    return _report(*reversed(rows) if reverse else rows)


def _allow_from_found(found, *, reason: str = "x", review_by: str = "2026-12-01"):
    return [
        {
            "fingerprint": f["fingerprint"],
            "rule": f["rule"],
            "path": f["path"],
            "reason": reason,
            "review_by": review_by,
        }
        for f in found
    ]


def test_exact_match_passes():
    found = cs.parse_semgrep(
        _report(
            _result("dynamic-urllib-use-detected", "server/engine.py", line=1106),
            _result("dynamic-urllib-use-detected", "server/engine.py", line=1159),
        )
    )
    v = cs.evaluate(found, _allow_from_found(found), TODAY)
    assert v["ok"]


def test_new_finding_fails():
    found = cs.parse_semgrep(_report(_result("eval-detected", "server/api.py", line=10)))
    v = cs.evaluate(found, [], TODAY)
    assert not v["ok"]
    assert v["new"] == found


def test_same_rule_path_count_but_different_finding_fails_new():
    old = cs.parse_semgrep(_report(_result("eval-detected", "server/api.py", line=10)))
    new = cs.parse_semgrep(_report(_result("eval-detected", "server/api.py", line=999)))

    v = cs.evaluate(new, _allow_from_found(old), TODAY)

    assert not v["ok"]
    assert v["new"] == new
    assert v["disappeared"] == _allow_from_found(old)
    assert new[0]["rule"] == old[0]["rule"] == "eval-detected"
    assert new[0]["path"] == old[0]["path"] == "server/api.py"


def test_disappeared_finding_is_flagged_to_tighten():
    old = cs.parse_semgrep(_report(_result("dynamic-urllib-use-detected", "server/engine.py", line=1106)))
    v = cs.evaluate([], _allow_from_found(old), TODAY)
    assert not v["ok"] and v["disappeared"] == _allow_from_found(old)


def test_expired_review_fails():
    found = cs.parse_semgrep(_report(_result("dynamic-urllib-use-detected", "server/engine.py", line=1106)))
    v = cs.evaluate(found, _allow_from_found(found, review_by="2026-01-01"), TODAY)
    assert not v["ok"] and v["expired"]


def test_undated_entry_fails():
    found = cs.parse_semgrep(_report(_result("dynamic-urllib-use-detected", "server/engine.py", line=1106)))
    allow = _allow_from_found(found)
    del allow[0]["review_by"]
    v = cs.evaluate(found, allow, TODAY)
    assert not v["ok"] and v["undated"]


def test_placeholder_or_empty_reason_fails():
    found = cs.parse_semgrep(_report(_result("dynamic-urllib-use-detected", "server/engine.py", line=1106)))
    for reason in (
        "",
        "   ",
        cs._PLACEHOLDER + " with detail",
        "placeholder",
        "TBD",
        "n/a",
    ):
        v = cs.evaluate(found, _allow_from_found(found, reason=reason), TODAY)
        assert not v["ok"] and v["unreviewed"]


def test_cmd_check_rejects_placeholder_reason(tmp_path):
    report = tmp_path / "semgrep.json"
    allow_file = tmp_path / "allow.json"
    report.write_text(
        json.dumps(_report(_result("dynamic-urllib-use-detected", "server/engine.py", line=1106, fp="fp"))),
        encoding="utf-8",
    )
    allow_file.write_text(
        json.dumps(
            {
                "allow": [
                    {
                        "fingerprint": "fp",
                        "rule": "dynamic-urllib-use-detected",
                        "path": "server/engine.py",
                        "reason": cs._PLACEHOLDER,
                        "review_by": "2026-12-01",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    class A:
        semgrep_json, allowlist, today = str(report), str(allow_file), "2026-06-09"

    assert cs.cmd_check(A()) == 1


def test_fallback_without_source_includes_location_and_message():
    base = cs.parse_semgrep(_report(_result("eval-detected", "server/api.py", line=10, message="old")))[0]
    moved = cs.parse_semgrep(_report(_result("eval-detected", "server/api.py", line=999, message="old")))[0]
    changed_message = cs.parse_semgrep(_report(_result("eval-detected", "server/api.py", line=10, message="new")))[0]

    assert base["fingerprint"] != moved["fingerprint"]
    assert base["fingerprint"] != changed_message["fingerprint"]


def test_source_fallback_survives_unrelated_line_insertions(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    before = "def reviewed():\n    dangerous(value)\n"
    path.write_text(before, encoding="utf-8")
    start = before.index("dangerous(value)")
    first = cs.parse_semgrep(
        _report(
            _result(
                "eval-detected",
                "server/api.py",
                line=2,
                fp="requires login",
                start_offset=start,
                end_offset=start + len("dangerous(value)"),
            )
        ),
        source_root=tmp_path,
    )[0]

    after = "unrelated = True\ndef reviewed():\n    harmless()\n    dangerous(value)\n"
    path.write_text(after, encoding="utf-8")
    shifted_start = after.index("dangerous(value)")
    shifted = cs.parse_semgrep(
        _report(
            _result(
                "eval-detected",
                "server/api.py",
                line=4,
                fp="requires login",
                start_offset=shifted_start,
                end_offset=shifted_start + len("dangerous(value)"),
            )
        ),
        source_root=tmp_path,
    )[0]

    assert shifted["fingerprint"] == first["fingerprint"]


def test_unique_source_relocation_between_functions_requires_review(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    before = "def reviewed():\n    dangerous(value)\n\ndef new_risk():\n    pass\n"
    path.write_text(before, encoding="utf-8")
    original = cs.parse_semgrep(_source_results(before), source_root=tmp_path)

    after = "def reviewed():\n    pass\n\ndef new_risk():\n    dangerous(value)\n"
    path.write_text(after, encoding="utf-8")
    relocated = cs.parse_semgrep(_source_results(after), source_root=tmp_path)

    verdict = cs.evaluate(relocated, _allow_from_found(original), TODAY)

    assert not verdict["ok"]
    assert verdict["new"] == relocated
    assert verdict["disappeared"] == _allow_from_found(original)


def test_unique_source_movement_within_same_function_keeps_identity(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    before = "def reviewed():\n    dangerous(value)\n    harmless()\n"
    path.write_text(before, encoding="utf-8")
    original = cs.parse_semgrep(_source_results(before), source_root=tmp_path)

    after = "def reviewed():\n    harmless()\n    dangerous(value)\n"
    path.write_text(after, encoding="utf-8")
    moved = cs.parse_semgrep(_source_results(after), source_root=tmp_path)

    assert moved == original


def test_sole_finding_moved_between_repeated_identical_blocks_requires_review(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    before = "def reviewed():\n    if flag:\n        dangerous(value)\n    if flag:\n        harmless()\n"
    path.write_text(before, encoding="utf-8")
    original = cs.parse_semgrep(_source_results(before), source_root=tmp_path)

    after = "def reviewed():\n    if flag:\n        harmless()\n    if flag:\n        dangerous(value)\n"
    path.write_text(after, encoding="utf-8")
    relocated = cs.parse_semgrep(_source_results(after), source_root=tmp_path)

    verdict = cs.evaluate(relocated, _allow_from_found(original), TODAY)

    assert not verdict["ok"]
    assert verdict["new"] == relocated
    assert verdict["disappeared"] == _allow_from_found(original)


def test_repeated_block_fallback_survives_harmless_line_insertions(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    before = "def reviewed():\n    if flag:\n        dangerous(value)\n    if flag:\n        harmless()\n"
    path.write_text(before, encoding="utf-8")
    original = cs.parse_semgrep(_source_results(before), source_root=tmp_path)

    after = (
        "unrelated = True\n"
        "def reviewed():\n"
        "    if flag:\n"
        "        harmless_setup()\n"
        "        dangerous(value)\n"
        "    if flag:\n"
        "        harmless()\n"
    )
    path.write_text(after, encoding="utf-8")
    shifted = cs.parse_semgrep(_source_results(after), source_root=tmp_path)

    assert shifted == original


def test_unique_source_without_lexical_context_uses_location(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    before = "dangerous(value)\n"
    path.write_text(before, encoding="utf-8")
    original = cs.parse_semgrep(_source_results(before), source_root=tmp_path)

    after = "unrelated = True\ndangerous(value)\n"
    path.write_text(after, encoding="utf-8")
    relocated = cs.parse_semgrep(_source_results(after), source_root=tmp_path)

    verdict = cs.evaluate(relocated, _allow_from_found(original), TODAY)

    assert not verdict["ok"]
    assert len(verdict["new"]) == 1
    assert len(verdict["disappeared"]) == 1


def test_unique_source_without_lexical_or_line_context_uses_byte_location(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    token = "dangerous(value)"
    before = f"{token}\n"
    path.write_text(before, encoding="utf-8")
    original_result = _source_results(before)["results"][0]
    del original_result["start"]["line"]
    del original_result["end"]["line"]
    original = cs.parse_semgrep(_report(original_result), source_root=tmp_path)

    after = f"unrelated = True\n{token}\n"
    path.write_text(after, encoding="utf-8")
    relocated_result = _source_results(after)["results"][0]
    del relocated_result["start"]["line"]
    del relocated_result["end"]["line"]
    relocated = cs.parse_semgrep(_report(relocated_result), source_root=tmp_path)

    verdict = cs.evaluate(relocated, _allow_from_found(original), TODAY)

    assert not verdict["ok"]
    assert len(verdict["new"]) == 1
    assert len(verdict["disappeared"]) == 1


def test_identical_source_matches_keep_distinct_fallback_fingerprints(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    source = "dangerous(value)\ndangerous(value)\n"
    path.write_text(source, encoding="utf-8")
    token = "dangerous(value)"
    second = source.rindex(token)
    found = cs.parse_semgrep(
        _report(
            _result(
                "eval-detected",
                "server/api.py",
                line=1,
                fp="requires login",
                start_offset=0,
                end_offset=len(token),
            ),
            _result(
                "eval-detected",
                "server/api.py",
                line=2,
                fp="requires login",
                start_offset=second,
                end_offset=second + len(token),
            ),
        ),
        source_root=tmp_path,
    )

    assert len({row["fingerprint"] for row in found}) == 2


def test_identical_duplicate_equal_count_swap_fails_closed(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    old_lines = ["padding"] * 40
    old_lines[9] = old_lines[19] = "dangerous(value)"
    old_source = "\n".join(old_lines) + "\n"
    path.write_text(old_source, encoding="utf-8")
    old = cs.parse_semgrep(_source_results(old_source), source_root=tmp_path)

    new_lines = ["padding"] * 40
    new_lines[19] = new_lines[29] = "dangerous(value)"
    new_source = "\n".join(new_lines) + "\n"
    path.write_text(new_source, encoding="utf-8")
    new = cs.parse_semgrep(_source_results(new_source), source_root=tmp_path)

    verdict = cs.evaluate(new, _allow_from_found(old), TODAY)

    assert not verdict["ok"]
    assert len(verdict["new"]) == 1
    assert len(verdict["disappeared"]) == 1


def test_adjacent_identical_duplicate_swap_cannot_reuse_first_last_context(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    old_lines = ["padding"] * 20
    old_lines[9] = old_lines[10] = "dangerous(value)"
    old_source = "\n".join(old_lines) + "\n"
    path.write_text(old_source, encoding="utf-8")
    old = cs.parse_semgrep(_source_results(old_source), source_root=tmp_path)

    new_lines = ["padding"] * 20
    new_lines[10] = new_lines[11] = "dangerous(value)"
    new_source = "\n".join(new_lines) + "\n"
    path.write_text(new_source, encoding="utf-8")
    new = cs.parse_semgrep(_source_results(new_source), source_root=tmp_path)

    assert not cs.evaluate(new, _allow_from_found(old), TODAY)["ok"]


def test_duplicate_context_fallback_survives_unrelated_line_insertion(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    before = "def first():\n    dangerous(value)\n\ndef second():\n    dangerous(value)\n"
    path.write_text(before, encoding="utf-8")
    original = cs.parse_semgrep(_source_results(before), source_root=tmp_path)

    after = (
        "unrelated setup\ndef first():\n    harmless()\n    dangerous(value)\n\ndef second():\n    dangerous(value)\n"
    )
    path.write_text(after, encoding="utf-8")
    shifted = cs.parse_semgrep(_source_results(after), source_root=tmp_path)

    assert shifted == original


def test_duplicate_context_fallback_is_stable_under_block_and_report_reordering(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    first = "def alpha():\n    dangerous(value)\n\ndef beta():\n    dangerous(value)\n"
    path.write_text(first, encoding="utf-8")
    original = cs.parse_semgrep(_source_results(first), source_root=tmp_path)

    reordered = "def beta():\n    dangerous(value)\n\ndef alpha():\n    dangerous(value)\n"
    path.write_text(reordered, encoding="utf-8")
    moved = cs.parse_semgrep(_source_results(reordered, reverse=True), source_root=tmp_path)

    assert moved == original


def test_valid_native_fingerprints_ignore_duplicate_fallback_anchoring(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    source = "dangerous(value)\ndangerous(value)\n"
    path.write_text(source, encoding="utf-8")
    rows = _source_results(source)["results"]
    rows[0]["extra"]["fingerprint"] = "native-first"
    rows[1]["extra"]["fingerprint"] = "native-second"

    found = cs.parse_semgrep(_report(*reversed(rows)), source_root=tmp_path)

    assert {row["fingerprint"] for row in found} == {"native-first", "native-second"}
    assert len({row["fallback_fingerprint"] for row in found}) == 2


def test_indistinguishable_fallback_duplicates_raise_instead_of_collapsing(tmp_path):
    path = tmp_path / "server" / "api.py"
    path.parent.mkdir()
    source = "dangerous(value)\n"
    path.write_text(source, encoding="utf-8")
    result = _source_results(source)["results"][0]

    with pytest.raises(ValueError, match="fallback identity is ambiguous"):
        cs.parse_semgrep(_report(result, result), source_root=tmp_path)


def test_update_preserves_reason_by_fingerprint(tmp_path):
    path = tmp_path / "allow.json"
    existing_found = cs.parse_semgrep(
        _report(_result("dynamic-urllib-use-detected", "server/engine.py", line=1106, fp="existing"))
    )
    path.write_text(json.dumps({"_README": "x", "allow": _allow_from_found(existing_found)}), encoding="utf-8")
    rep = tmp_path / "sg.json"
    rep.write_text(
        json.dumps(
            _report(
                _result("dynamic-urllib-use-detected", "server/engine.py", line=1106, fp="existing"),
                _result("eval-detected", "new.py", line=1, fp="new"),
            )
        ),
        encoding="utf-8",
    )

    class A:
        semgrep_json, allowlist, today, update = str(rep), str(path), "2026-06-09", True

    assert cs.cmd_update(A()) == 0
    out = {a["fingerprint"]: a for a in json.loads(path.read_text())["allow"]}
    assert out["existing"]["reason"] == "x"
    assert out["new"]["reason"].startswith("TODO")
    assert "count" not in out["existing"]


def test_update_does_not_transfer_current_review_to_replacement_at_same_rule_path(tmp_path):
    path = tmp_path / "allow.json"
    path.write_text(
        json.dumps(
            {
                "_README": "x",
                "allow": [
                    {
                        "fingerprint": "superseded",
                        "rule": "eval-detected",
                        "path": "server/api.py",
                        "reason": "reviewed old finding",
                        "review_by": "2026-12-01",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    rep = tmp_path / "sg.json"
    rep.write_text(
        json.dumps(_report(_result("eval-detected", "server/api.py", fp="replacement"))),
        encoding="utf-8",
    )

    class A:
        semgrep_json, allowlist, today, update = str(rep), str(path), "2026-06-09", True

    assert cs.cmd_update(A()) == 0
    replacement = json.loads(path.read_text())["allow"][0]
    assert replacement["fingerprint"] == "replacement"
    assert replacement["reason"] == cs._PLACEHOLDER
    assert replacement["review_by"] == "2027-06-09"


def test_update_preserves_only_matching_current_review_for_duplicate_rule_path(tmp_path):
    path = tmp_path / "allow.json"
    path.write_text(
        json.dumps(
            {
                "_README": "x",
                "allow": [
                    {
                        "fingerprint": "reviewed",
                        "rule": "eval-detected",
                        "path": "server/api.py",
                        "reason": "reviewed exact finding",
                        "review_by": "2026-12-01",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    rep = tmp_path / "sg.json"
    rep.write_text(
        json.dumps(
            _report(
                _result("eval-detected", "server/api.py", line=1, fp="reviewed"),
                _result("eval-detected", "server/api.py", line=2, fp="new-neighbor"),
            )
        ),
        encoding="utf-8",
    )

    class A:
        semgrep_json, allowlist, today, update = str(rep), str(path), "2026-06-09", True

    assert cs.cmd_update(A()) == 0
    out = {a["fingerprint"]: a for a in json.loads(path.read_text())["allow"]}
    assert out["reviewed"]["reason"] == "reviewed exact finding"
    assert out["reviewed"]["review_by"] == "2026-12-01"
    assert out["new-neighbor"]["reason"] == cs._PLACEHOLDER
    assert out["new-neighbor"]["review_by"] == "2027-06-09"


def test_update_preserves_review_by_exact_stable_fallback_identity(tmp_path):
    path = tmp_path / "allow.json"
    report = _report(_result("eval-detected", "server/api.py", line=7, fp="native-current"))
    finding = cs.parse_semgrep(report)[0]
    path.write_text(
        json.dumps(
            {
                "_README": "x",
                "allow": [
                    {
                        "fingerprint": finding["fallback_fingerprint"],
                        "rule": finding["rule"],
                        "path": finding["path"],
                        "reason": "reviewed stable fallback identity",
                        "review_by": "2026-12-01",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    rep = tmp_path / "sg.json"
    rep.write_text(json.dumps(report), encoding="utf-8")

    class A:
        semgrep_json, allowlist, today, update = str(rep), str(path), "2026-06-09", True

    assert cs.cmd_update(A()) == 0
    updated = json.loads(path.read_text())["allow"][0]
    assert updated["fingerprint"] == "native-current"
    assert updated["reason"] == "reviewed stable fallback identity"
    assert updated["review_by"] == "2026-12-01"


def test_update_preserves_legacy_count_allowlist_reason_by_rule_path(tmp_path):
    path = tmp_path / "allow.json"
    path.write_text(
        json.dumps(
            {
                "_README": "x",
                "allow": [
                    {
                        "rule": "dynamic-urllib-use-detected",
                        "path": "server/engine.py",
                        "count": 2,
                        "reason": "reviewed dynamic FRED fetches",
                        "review_by": "2026-12-01",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    rep = tmp_path / "sg.json"
    rep.write_text(
        json.dumps(
            _report(
                _result("dynamic-urllib-use-detected", "server/engine.py", line=1106),
                _result("dynamic-urllib-use-detected", "server/engine.py", line=1159),
            )
        ),
        encoding="utf-8",
    )

    class A:
        semgrep_json, allowlist, today, update = str(rep), str(path), "2026-06-09", True

    assert cs.cmd_update(A()) == 0
    out = json.loads(path.read_text())["allow"]
    assert len(out) == 2
    assert {a["reason"] for a in out} == {"reviewed dynamic FRED fetches"}
    assert all("fingerprint" in a and "count" not in a for a in out)
