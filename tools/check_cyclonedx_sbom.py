#!/usr/bin/env python3
"""Validate the required top-level structure of a CycloneDX JSON SBOM."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def validate_sbom(path: Path) -> tuple[str, int]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read CycloneDX JSON: {exc}") from exc

    if not isinstance(document, dict):
        raise ValueError("CycloneDX document must be a JSON object")
    if document.get("bomFormat") != "CycloneDX":
        raise ValueError("bomFormat must be CycloneDX")
    spec_version = document.get("specVersion")
    if not isinstance(spec_version, str) or not spec_version.strip():
        raise ValueError("specVersion must be a non-empty string")
    components = document.get("components")
    if not isinstance(components, list):
        raise ValueError("components must be an array")
    if any(not isinstance(component, dict) for component in components):
        raise ValueError("every component must be a JSON object")
    return spec_version, len(components)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sbom", type=Path)
    args = parser.parse_args()
    version, component_count = validate_sbom(args.sbom)
    print(f"[sbom-check] CycloneDX {version}; {component_count} component(s)")


if __name__ == "__main__":
    main()
