import json
import sys
from collections import Counter
from pathlib import Path

from tools.check_warnings import (
    allowed_for_surface,
    compare_warnings,
    extract_warnings,
    main,
    prune_surface,
    update_surface,
)


def test_message_normalization_is_path_and_counter_stable() -> None:
    repo_a = Path("/tmp/meridian-a").resolve()
    repo_b = Path("/Users/example/work/meridian-b").resolve()

    output_a = f"""
{repo_a}/src/App.jsx
  9:4  warning  loaded {repo_a}/node_modules/pkg/index.js from /private/tmp/run-123/cache/file-abc123def456.js in 812ms worker 14  custom/rule
"""
    output_b = f"""
{repo_b}/src/App.jsx
  9:4  warning  loaded {repo_b}/node_modules/pkg/index.js from /var/folders/run-999/cache/file-fff999eee888.js in 7ms worker 3  custom/rule
"""

    fingerprint_a = next(iter(extract_warnings(output_a, repo_a)))
    fingerprint_b = next(iter(extract_warnings(output_b, repo_b)))

    assert fingerprint_a == fingerprint_b
    assert (
        fingerprint_a == "eslint|src/App.jsx|9:4|custom/rule|loaded <repo>/node_modules/pkg/index.js "
        "from <abs-path> in <duration> worker <num>"
    )


def test_message_normalization_keeps_regex_literals() -> None:
    repo = Path("/Users/example/work/meridian").resolve()
    kept = f"""
{repo}/src/App.jsx
  4100:3  warning  'privacy' is defined but never used. Allowed unused args must match /^_/u  no-unused-vars
"""
    assert next(iter(extract_warnings(kept, repo))) == (
        "eslint|src/App.jsx|4100:3|no-unused-vars|"
        "'privacy' is defined but never used. Allowed unused args must match /^_/u"
    )

    abspath = f"""
{repo}/src/App.jsx
  5:1  warning  bad import from /usr/local/lib/node_modules/x/y.js seen  import/x
"""
    fingerprint = next(iter(extract_warnings(abspath, repo)))
    assert "<abs-path>" in fingerprint
    assert "/usr/local/lib" not in fingerprint


def test_compare_update_and_prune_ratchet_warning_fingerprints() -> None:
    repo = Path("/repo").resolve()
    output = """
/repo/src/App.jsx
  10:5  warning  reviewed warning  reviewed/rule
  11:5  warning  new warning  new/rule
"""
    observed = extract_warnings(output, repo)
    known = "eslint|src/App.jsx|10:5|reviewed/rule|reviewed warning"
    new = "eslint|src/App.jsx|11:5|new/rule|new warning"
    resolved = "eslint|src/Removed.jsx|1:1|old/rule|resolved warning"

    allowed = {known: 1, resolved: 1}

    unexpected, resolved_entries = compare_warnings(observed, allowed)
    assert unexpected == [(new, 1, 0)]
    assert resolved_entries == [(resolved, 0, 1)]

    update_data = {
        "schema_version": 1,
        "surfaces": {"unit": {"command": "old", "allowed": dict(allowed)}},
    }
    update_surface(update_data, "unit", ["unit"], observed)
    assert allowed_for_surface(update_data, "unit") == {known: 1, new: 1, resolved: 1}

    prune_data = {
        "schema_version": 1,
        "surfaces": {"unit": {"command": "old", "allowed": dict(allowed)}},
    }
    prune_surface(prune_data, "unit", ["unit"], observed)
    assert allowed_for_surface(prune_data, "unit") == {known: 1}

    update_then_prune_data = {
        "schema_version": 1,
        "surfaces": {"unit": {"command": "old", "allowed": dict(allowed)}},
    }
    update_surface(update_then_prune_data, "unit", ["unit"], observed)
    prune_surface(update_then_prune_data, "unit", ["unit"], observed)
    final_allowed = allowed_for_surface(update_then_prune_data, "unit")

    assert final_allowed == {known: 1, new: 1}
    assert compare_warnings(observed, final_allowed) == ([], [])


def test_prune_tightens_decreased_warning_counts() -> None:
    observed = Counter({"known": 1, "new": 1})
    data = {
        "schema_version": 1,
        "surfaces": {
            "unit": {
                "command": "old",
                "allowed": {"known": 2, "wildcard": "*", "resolved": 1},
            }
        },
    }

    prune_surface(data, "unit", ["unit"], observed)

    assert allowed_for_surface(data, "unit") == {"known": 1}


def test_update_and_prune_flags_write_baseline_additively(tmp_path: Path) -> None:
    repo = Path.cwd().resolve()
    known = "eslint|src/App.jsx|10:5|reviewed/rule|reviewed warning"
    new = "eslint|src/App.jsx|11:5|new/rule|new warning"
    resolved = "eslint|src/Removed.jsx|1:1|old/rule|resolved warning"
    baseline = tmp_path / "warning-baseline.json"
    baseline.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "surfaces": {
                    "unit": {
                        "command": "old",
                        "allowed": {known: 1, resolved: 1},
                    }
                },
            }
        ),
        encoding="utf-8",
    )
    output = f"""
{repo}/src/App.jsx
  10:5  warning  reviewed warning  reviewed/rule
  11:5  warning  new warning  new/rule
"""

    update_rc = main(
        [
            "--baseline",
            str(baseline),
            "--surface",
            "unit",
            "--update",
            "--",
            sys.executable,
            "-c",
            f"print({output!r})",
        ]
    )
    assert update_rc == 0
    update_data = json.loads(baseline.read_text(encoding="utf-8"))
    assert update_data["surfaces"]["unit"]["allowed"] == {known: 1, new: 1, resolved: 1}

    prune_rc = main(
        [
            "--baseline",
            str(baseline),
            "--surface",
            "unit",
            "--prune",
            "--",
            sys.executable,
            "-c",
            f"print({output!r})",
        ]
    )
    assert prune_rc == 0

    contents = baseline.read_text(encoding="utf-8")
    assert contents.endswith("\n")
    prune_data = json.loads(contents)
    assert prune_data["surfaces"]["unit"]["allowed"] == {known: 1, new: 1}


def test_prune_without_update_refuses_unexpected_warnings(tmp_path: Path, capsys) -> None:
    repo = Path.cwd().resolve()
    known = "eslint|src/App.jsx|10:5|reviewed/rule|reviewed warning"
    new = "eslint|src/App.jsx|11:5|new/rule|new warning"
    baseline = tmp_path / "warning-baseline.json"
    original = {
        "schema_version": 1,
        "surfaces": {
            "unit": {
                "command": "old",
                "allowed": {known: 1},
            }
        },
    }
    baseline.write_text(json.dumps(original), encoding="utf-8")
    output = f"""
{repo}/src/App.jsx
  10:5  warning  reviewed warning  reviewed/rule
  11:5  warning  new warning  new/rule
"""

    prune_rc = main(
        [
            "--baseline",
            str(baseline),
            "--surface",
            "unit",
            "--prune",
            "--",
            sys.executable,
            "-c",
            f"print({output!r})",
        ]
    )

    assert prune_rc == 1
    assert json.loads(baseline.read_text(encoding="utf-8")) == original
    captured = capsys.readouterr()
    assert "--prune refused" in captured.err
    assert new in captured.err
