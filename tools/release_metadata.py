from __future__ import annotations

import json
import re
from collections.abc import Mapping
from pathlib import Path

import tomllib

SEMVER_RE = re.compile(r"\d+\.\d+\.\d+")
CURRENT_RELEASE_RE = re.compile(r"Current application version: \*\*v(\d+\.\d+\.\d+)\*\*\.")
VERSION_PATHS = (
    "package.json",
    "package-lock.json",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock",
    "docs/releases/current.md",
)


def _meridian_lock_version(lock: dict) -> str:
    entries = [entry for entry in lock.get("package", []) if entry.get("name") == "meridian"]
    if len(entries) != 1:
        raise ValueError("Cargo.lock must contain exactly one meridian package")
    return str(entries[0].get("version", ""))


def package_version_from_text(text: str) -> str:
    version = str(json.loads(text).get("version", ""))
    if SEMVER_RE.fullmatch(version) is None:
        raise ValueError("package.json version must be x.y.z SemVer")
    return version


def read_release_version_texts(texts: Mapping[str, str]) -> str:
    missing = sorted(set(VERSION_PATHS) - set(texts))
    if missing:
        raise ValueError(f"missing release metadata: {', '.join(missing)}")

    package_lock = json.loads(texts["package-lock.json"])
    tauri = json.loads(texts["src-tauri/tauri.conf.json"])
    cargo_manifest = tomllib.loads(texts["src-tauri/Cargo.toml"])
    cargo_lock = tomllib.loads(texts["src-tauri/Cargo.lock"])
    current_match = CURRENT_RELEASE_RE.search(texts["docs/releases/current.md"])
    if current_match is None:
        raise ValueError("docs/releases/current.md has no canonical application version marker")

    version = package_version_from_text(texts["package.json"])
    versions = {
        version,
        str(package_lock.get("version", "")),
        str(package_lock.get("packages", {}).get("", {}).get("version", "")),
        str(tauri.get("version", "")),
        str(cargo_manifest.get("package", {}).get("version", "")),
        _meridian_lock_version(cargo_lock),
        current_match.group(1),
    }
    if versions != {version}:
        raise ValueError(f"release versions are not synchronized: {', '.join(sorted(versions))}")
    return version


def read_release_version(root: Path) -> str:
    texts = {path: (root / path).read_text(encoding="utf-8") for path in VERSION_PATHS}
    return read_release_version_texts(texts)


def semver_tuple(version: str) -> tuple[int, int, int]:
    if SEMVER_RE.fullmatch(version) is None:
        raise ValueError("release version must be x.y.z SemVer")
    return tuple(int(part) for part in version.split("."))  # type: ignore[return-value]
