import json
from pathlib import Path

import pytest
import tomllib
from packaging.requirements import Requirement
from packaging.version import Version

ROOT = Path(__file__).resolve().parents[1]


def _soupsieve_requirement(filename: str) -> Requirement:
    line = next(line for line in (ROOT / filename).read_text().splitlines() if line.startswith("soupsieve"))
    return Requirement(line.removesuffix("\\").strip())


@pytest.mark.parametrize("lockfile", ["requirements.lock", "requirements-dev.lock"])
def test_soupsieve_source_and_locks_exclude_the_vulnerable_release(lockfile):
    source = _soupsieve_requirement("requirements.txt")
    locked = _soupsieve_requirement(lockfile)
    version = Version(next(spec.version for spec in locked.specifier if spec.operator == "=="))

    assert Version("3.0.4") not in source.specifier
    assert version >= Version("4.0")
    assert version in source.specifier


@pytest.mark.parametrize("lockfile", ["requirements.lock", "requirements-dev.lock"])
def test_locked_certifi_excludes_the_compromised_emsign_roots(lockfile):
    line = next(line for line in (ROOT / lockfile).read_text().splitlines() if line.startswith("certifi=="))
    version = Version(line.removeprefix("certifi==").removesuffix("\\").strip())

    assert version >= Version("2026.10.19")


@pytest.mark.parametrize("lockfile", ["requirements.lock", "requirements-dev.lock"])
def test_locked_setuptools_validates_wheel_namespace_entries(lockfile):
    line = next(line for line in (ROOT / lockfile).read_text().splitlines() if line.startswith("setuptools=="))
    version = Version(line.removeprefix("setuptools==").removesuffix("\\").strip())

    assert version >= Version("84.1.0")


def test_all_locked_undici_copies_stay_on_the_reviewed_patched_line():
    packages = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    versions = [
        Version(package["version"]) for path, package in packages.items() if path.endswith("node_modules/undici")
    ]

    assert versions, "Review this guard if undici leaves the dependency graph"
    fixed_by_major = {7: Version("7.30.1"), 8: Version("8.12.2")}
    assert all(version.major in fixed_by_major and version >= fixed_by_major[version.major] for version in versions)


def test_all_locked_source_map_js_copies_exclude_unbounded_section_offsets():
    packages = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    versions = [
        Version(package["version"]) for path, package in packages.items() if path.endswith("node_modules/source-map-js")
    ]

    assert versions, "Review this guard if source-map-js leaves the dependency graph"
    assert all(version >= Version("1.2.2") for version in versions)


def test_all_locked_vite_copies_include_the_dev_server_fixes():
    fixed_by_line = {(8, 1): Version("8.1.6"), (8, 2): Version("8.2.4"), (8, 3): Version("8.3.3")}
    packages = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    versions = [Version(package["version"]) for path, package in packages.items() if path.endswith("node_modules/vite")]

    assert versions, "Review this guard if vite leaves the dependency graph"
    assert all(
        version.major == 8 and version >= fixed_by_line.get(version.release[:2], Version("8.3.3"))
        for version in versions
    )


def test_all_locked_vitest_mocker_copies_include_the_mock_registration_fixes():
    packages = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    versions = [
        Version(package["version"])
        for path, package in packages.items()
        if path.endswith("node_modules/@vitest/mocker")
    ]

    assert versions, "Review this guard if @vitest/mocker leaves the dependency graph"
    fixed_by_major = {4: Version("4.1.12"), 5: Version("5.0.3")}
    assert all(version.major in fixed_by_major and version >= fixed_by_major[version.major] for version in versions)


def test_all_locked_zod_copies_bound_array_issue_collection():
    packages = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    versions = [Version(package["version"]) for path, package in packages.items() if path.endswith("node_modules/zod")]

    assert versions, "Review this guard if zod leaves the dependency graph"
    assert all(version >= Version("4.6.6") for version in versions)


def test_all_locked_tokio_copies_include_the_async_fd_io_safety_fix():
    packages = tomllib.loads((ROOT / "src-tauri/Cargo.lock").read_text(encoding="utf-8"))["package"]
    versions = [Version(package["version"]) for package in packages if package["name"] == "tokio"]

    assert versions, "Review this guard if tokio leaves the dependency graph"
    assert all(Version("1.51.6") <= version < Version("1.52") or version >= Version("1.53.3") for version in versions)


def test_all_locked_rustix_copies_initialize_only_the_written_xattr_bytes():
    packages = tomllib.loads((ROOT / "src-tauri/Cargo.lock").read_text(encoding="utf-8"))["package"]
    versions = [Version(package["version"]) for package in packages if package["name"] == "rustix"]

    assert versions, "Review this guard if rustix leaves the dependency graph"
    assert all(version < Version("1.0.0") or version >= Version("1.1.6") for version in versions)
