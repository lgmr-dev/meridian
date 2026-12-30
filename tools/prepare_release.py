#!/usr/bin/env python3
"""Synchronize Meridian release metadata for a single release pull request."""

from __future__ import annotations

import argparse
import re
from pathlib import Path

if __package__:
    from tools.release_metadata import VERSION_PATHS, read_release_version, semver_tuple
else:
    from release_metadata import VERSION_PATHS, read_release_version, semver_tuple

ROOT = Path(__file__).resolve().parents[1]

PATTERNS = {
    "package.json": r'(^\{\n  "name": "meridian",\n  "version": ")[^"]+("[,\n])',
    "package-lock.json": (
        r'(^\{\n  "name": "meridian",\n  "version": ")[^"]+("[,\n])',
        r'("packages": \{\n    "": \{\n      "name": "meridian",\n      "version": ")[^"]+("[,\n])',
    ),
    "src-tauri/tauri.conf.json": r'("productName": "Meridian",\n  "version": ")[^"]+("[,\n])',
    "src-tauri/Cargo.toml": r'(^\[package\]\nname = "meridian"\nversion = ")[^"]+("\n)',
    "src-tauri/Cargo.lock": r'(\[\[package\]\]\nname = "meridian"\nversion = ")[^"]+("\n)',
    "docs/releases/current.md": r"(Current application version: \*\*v)[0-9]+\.[0-9]+\.[0-9]+(\*\*\.)",
}


def _replace_once(text: str, pattern: str, version: str, path: str) -> str:
    updated, count = re.subn(pattern, rf"\g<1>{version}\g<2>", text, count=1, flags=re.MULTILINE)
    if count != 1:
        raise ValueError(f"{path}: expected exactly one canonical version field")
    return updated


def prepare_release(root: Path, version: str) -> None:
    current = read_release_version(root)
    if semver_tuple(version) <= semver_tuple(current):
        raise ValueError(f"release version {version} must be greater than current {current}")

    updates: dict[Path, str] = {}
    for relative in VERSION_PATHS:
        path = root / relative
        text = path.read_text(encoding="utf-8")
        patterns = PATTERNS[relative]
        if isinstance(patterns, str):
            patterns = (patterns,)
        for pattern in patterns:
            text = _replace_once(text, pattern, version, relative)
        updates[path] = text

    for path, text in updates.items():
        path.write_text(text, encoding="utf-8")
    verified = read_release_version(root)
    if verified != version:
        raise RuntimeError(f"release metadata verification returned {verified}, expected {version}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    args = parser.parse_args()
    prepare_release(ROOT, args.version)
    print(f"Prepared Meridian v{args.version}; commit these synchronized files in one release PR.")


if __name__ == "__main__":
    main()
