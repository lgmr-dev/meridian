from __future__ import annotations

from pathlib import Path

from tools import check_dependency_licenses as checker


class FakeMetadata(dict):
    def get_all(self, key: str):
        value = self.get(key)
        if value is None:
            return []
        return value if isinstance(value, list) else [value]


class FakeDistribution:
    def __init__(self, name: str, license_text: str) -> None:
        self.name = name
        self.metadata = FakeMetadata({"Name": name, "License-Expression": license_text})


def test_locked_python_package_names_parse_hash_pinned_lockfiles(tmp_path: Path) -> None:
    lock = tmp_path / "requirements-dev.lock"
    lock.write_text(
        "\n".join(
            [
                "# generated",
                "Example_Pkg==1.2.3 \\",
                "    --hash=sha256:abc",
                "requests[socks]==2.32.0 \\",
                "    --hash=sha256:def",
                "windows-only==1.0 ; sys_platform == 'not-a-real-platform' \\",
                "    --hash=sha256:ghi",
                "    # via something",
            ]
        ),
        encoding="utf-8",
    )

    assert checker.locked_python_package_names((lock,)) == {"example-pkg", "requests"}


def test_license_check_ignores_unlocked_ambient_python_packages(monkeypatch) -> None:
    policy = {
        "allowed_licenses": ["MIT"],
        "allowed_license_expressions": [],
        "package_overrides": {},
    }
    monkeypatch.setattr(checker, "load_policy", lambda: policy)
    monkeypatch.setattr(checker, "locked_python_package_names", lambda: {"tracked-package"})
    monkeypatch.setattr(
        checker.metadata,
        "distributions",
        lambda: [
            FakeDistribution("tracked-package", "MIT"),
            FakeDistribution("ambient-package", "LGPLv3"),
        ],
    )
    monkeypatch.setattr(checker, "node_packages", lambda: [])

    assert checker.main() == 0


def test_license_check_fails_when_locked_python_package_is_missing(monkeypatch) -> None:
    policy = {
        "allowed_licenses": ["MIT"],
        "allowed_license_expressions": [],
        "package_overrides": {},
    }
    monkeypatch.setattr(checker, "load_policy", lambda: policy)
    monkeypatch.setattr(checker, "locked_python_package_names", lambda: {"missing-package"})
    monkeypatch.setattr(checker.metadata, "distributions", lambda: [])
    monkeypatch.setattr(checker, "node_packages", lambda: [])

    assert checker.main() == 1
