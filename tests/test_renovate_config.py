from __future__ import annotations

import json
import re
import shlex
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RENOVATE_HEADER_OPTIONS = ["--universal", "--python-version=3.12", "--generate-hashes"]


def test_renovate_config_enables_dashboard_and_config_migration():
    config = json.loads((ROOT / "renovate.json").read_text())

    assert config["configMigration"] is True
    assert config["dependencyDashboard"] == {"enabled": True, "osvVulnerabilitySummary": "unresolved"}
    assert config["vulnerabilityAlerts"]["enabled"] is True
    assert config["osvVulnerabilityAlerts"] is True
    assert config["automerge"] is False
    assert config["extends"] == ["config:recommended", "helpers:pinGitHubActionDigests"]


def test_renovate_blocks_standalone_python_toolchain_base_bumps():
    config = json.loads((ROOT / "renovate.json").read_text())
    matching_rules = [
        rule
        for rule in config["packageRules"]
        if rule.get("matchManagers") == ["dockerfile"]
        and rule.get("matchFileNames") == ["Dockerfile.toolchain"]
        and rule.get("matchPackageNames") == ["python"]
    ]

    assert matching_rules
    assert matching_rules[0]["enabled"] is False


def test_renovate_updates_the_tauri_npm_api_with_the_rust_crate():
    config = json.loads((ROOT / "renovate.json").read_text())
    tauri_rules = [rule for rule in config["packageRules"] if "tauri" in rule.get("matchPackageNames", [])]

    assert len(tauri_rules) == 1
    assert "@tauri-apps/api" in tauri_rules[0]["matchPackageNames"]
    assert tauri_rules[0]["groupName"]


def pip_compile_lock_files():
    config = json.loads((ROOT / "renovate.json").read_text())
    names = [path.name for path in ROOT.glob("*.lock")]
    matches = {}
    for pattern in config["pip-compile"]["managerFilePatterns"]:
        assert pattern.startswith("/") and pattern.endswith("/"), pattern
        regex = re.compile(pattern[1:-1])
        matches[pattern] = [name for name in names if regex.search(name)]
    return matches


def test_each_pip_compile_pattern_matches_a_lock_file():
    for pattern, files in pip_compile_lock_files().items():
        assert files, f"{pattern} matches no lock file"


def test_the_pip_compile_patterns_cover_both_lock_files():
    matched = {name for files in pip_compile_lock_files().values() for name in files}
    assert matched == {"requirements.lock", "requirements-dev.lock"}


def test_each_lock_header_has_only_options_that_renovate_reads():
    for files in pip_compile_lock_files().values():
        for name in files:
            command = (ROOT / name).read_text().splitlines()[1].lstrip("# ")
            words = shlex.split(command)
            assert words[:3] == ["uv", "pip", "compile"], name
            assert words[4:] == [*RENOVATE_HEADER_OPTIONS, f"--output-file={name}"], name
