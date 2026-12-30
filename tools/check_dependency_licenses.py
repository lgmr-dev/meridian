#!/usr/bin/env python3

from __future__ import annotations

import json
import re
import sys
from importlib import metadata
from pathlib import Path

from packaging.requirements import InvalidRequirement, Requirement

ROOT = Path(__file__).resolve().parents[1]
POLICY_PATH = ROOT / "docs/security/dependency-license-allowlist.json"
PYTHON_LOCK_PATHS = (ROOT / "requirements.lock", ROOT / "requirements-dev.lock")
COPYLEFT_RE = re.compile(r"\b(A?GPL|LGPL|SSPL)\b", re.IGNORECASE)


def load_policy() -> dict:
    with POLICY_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)


def normalize(value: str | None) -> str:
    value = (value or "").strip()
    return re.sub(r"\s+", " ", value)


def canonical_name(value: str) -> str:
    return re.sub(r"[-_.]+", "-", value).lower()


def locked_python_package_names(lock_paths: tuple[Path, ...] = PYTHON_LOCK_PATHS) -> set[str]:
    names: set[str] = set()
    for lock_path in lock_paths:
        if not lock_path.exists():
            continue
        for line in lock_path.read_text(encoding="utf-8").splitlines():
            candidate = line.strip().removesuffix("\\").strip()
            if not candidate or candidate.startswith("#") or candidate.startswith("--hash"):
                continue
            try:
                requirement = Requirement(candidate)
            except InvalidRequirement:
                continue
            if requirement.marker is None or requirement.marker.evaluate():
                names.add(canonical_name(requirement.name))
    return names


def python_license(dist: metadata.Distribution) -> str:
    meta = dist.metadata
    value = normalize(meta.get("License-Expression"))
    if value:
        return value
    classifiers = meta.get_all("Classifier") or []
    for classifier in classifiers:
        if classifier.startswith("License ::"):
            return classifier.rsplit("::", 1)[-1].strip()
    value = normalize(meta.get("License"))
    if value:
        return value
    return "UNKNOWN"


def node_packages() -> list[tuple[str, str, str]]:
    lock_path = ROOT / "package-lock.json"
    if not lock_path.exists():
        return []
    with lock_path.open(encoding="utf-8") as handle:
        lock = json.load(handle)

    result = []
    for path, package in (lock.get("packages") or {}).items():
        if not path.startswith("node_modules/"):
            continue
        name = path.removeprefix("node_modules/")
        if "/node_modules/" in name:
            name = name.rsplit("/node_modules/", 1)[-1]
        license_value = package.get("license")
        if isinstance(license_value, dict):
            license_text = normalize(license_value.get("type"))
        else:
            license_text = normalize(str(license_value or "UNKNOWN"))
        result.append(("npm", name, license_text))
    return result


def is_allowed(ecosystem: str, name: str, license_text: str, policy: dict) -> bool:
    overrides = policy.get("package_overrides", {}).get(ecosystem, {})
    if name in overrides:
        return bool(overrides[name].get("approved", False))
    if COPYLEFT_RE.search(license_text):
        return False
    if license_text in policy["allowed_licenses"]:
        return True
    return license_text in policy.get("allowed_license_expressions", [])


def main() -> int:
    policy = load_policy()
    findings: list[str] = []
    installed = {
        canonical_name(dist.metadata.get("Name") or dist.name or "UNKNOWN"): dist for dist in metadata.distributions()
    }

    for locked_name in sorted(locked_python_package_names()):
        dist = installed.get(locked_name)
        if dist is None:
            findings.append(f"python:{locked_name}: LOCKED BUT NOT INSTALLED")
            continue
        name = dist.metadata.get("Name") or dist.name or locked_name
        license_text = python_license(dist)
        if not is_allowed("python", name, license_text, policy):
            findings.append(f"python:{name}: {license_text}")

    for ecosystem, name, license_text in node_packages():
        if not is_allowed(ecosystem, name, license_text, policy):
            findings.append(f"{ecosystem}:{name}: {license_text}")

    if findings:
        print("[license-check] unapproved dependency licenses:", file=sys.stderr)
        for finding in sorted(findings):
            print(f"  - {finding}", file=sys.stderr)
        print(f"[license-check] update {POLICY_PATH} only after owner approval.", file=sys.stderr)
        return 1

    print("[license-check] dependency licenses approved")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
