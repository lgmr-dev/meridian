from __future__ import annotations

import json
import re
from pathlib import Path

import tomllib

from tools.release_metadata import read_release_version

ROOT = Path(__file__).resolve().parents[1]


def test_release_version_is_semver_and_synchronized() -> None:
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    package_lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    tauri = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))

    with (ROOT / "src-tauri/Cargo.toml").open("rb") as handle:
        cargo_manifest = tomllib.load(handle)
    with (ROOT / "src-tauri/Cargo.lock").open("rb") as handle:
        cargo_lock = tomllib.load(handle)

    version = package["version"]
    assert re.fullmatch(r"\d+\.\d+\.\d+", version)

    meridian_lock_entries = [entry for entry in cargo_lock["package"] if entry["name"] == "meridian"]
    assert len(meridian_lock_entries) == 1
    assert {
        package_lock["version"],
        package_lock["packages"][""]["version"],
        tauri["version"],
        cargo_manifest["package"]["version"],
        meridian_lock_entries[0]["version"],
    } == {version}
    assert read_release_version(ROOT) == version
