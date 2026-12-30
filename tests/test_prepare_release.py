from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from tools.prepare_release import prepare_release
from tools.release_metadata import VERSION_PATHS, read_release_version

ROOT = Path(__file__).resolve().parents[1]


def _metadata_tree(tmp_path: Path) -> Path:
    for relative in VERSION_PATHS:
        source = ROOT / relative
        target = tmp_path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    return tmp_path


def _next_patch(version: str) -> str:
    major, minor, patch = (int(part) for part in version.split("."))
    return f"{major}.{minor}.{patch + 1}"


def test_prepare_release_updates_every_canonical_version_field(tmp_path: Path):
    root = _metadata_tree(tmp_path)
    current = read_release_version(root)
    candidate = _next_patch(current)

    prepare_release(root, candidate)

    assert read_release_version(root) == candidate
    assert f'"version": "{current}"' not in (root / "package.json").read_text()
    assert f"Current application version: **v{candidate}**." in (root / "docs/releases/current.md").read_text()


@pytest.mark.parametrize("candidate", ["current", "lower", "invalid"])
def test_prepare_release_rejects_non_increasing_or_invalid_versions(tmp_path: Path, candidate: str):
    root = _metadata_tree(tmp_path)
    current = read_release_version(root)
    version = {"current": current, "lower": "0.0.0", "invalid": "next"}[candidate]
    before = {path: (root / path).read_bytes() for path in VERSION_PATHS}

    with pytest.raises(ValueError):
        prepare_release(root, version)

    assert {path: (root / path).read_bytes() for path in VERSION_PATHS} == before
