from __future__ import annotations

import json
from pathlib import Path

import pytest

from tools import check_cyclonedx_sbom


def _write_sbom(tmp_path: Path, document: object) -> Path:
    path = tmp_path / "sbom.cyclonedx.json"
    path.write_text(json.dumps(document), encoding="utf-8")
    return path


def test_validate_sbom_accepts_cyclonedx_components(tmp_path: Path):
    path = _write_sbom(
        tmp_path,
        {"bomFormat": "CycloneDX", "specVersion": "1.6", "components": [{"type": "library", "name": "x"}]},
    )

    assert check_cyclonedx_sbom.validate_sbom(path) == ("1.6", 1)


@pytest.mark.parametrize(
    ("document", "message"),
    [
        ([], "JSON object"),
        ({"bomFormat": "SPDX", "specVersion": "1.6", "components": []}, "bomFormat"),
        ({"bomFormat": "CycloneDX", "specVersion": "", "components": []}, "specVersion"),
        ({"bomFormat": "CycloneDX", "specVersion": "1.6", "components": {}}, "components"),
        ({"bomFormat": "CycloneDX", "specVersion": "1.6", "components": ["x"]}, "every component"),
    ],
)
def test_validate_sbom_rejects_malformed_structure(tmp_path: Path, document: object, message: str):
    path = _write_sbom(tmp_path, document)

    with pytest.raises(ValueError, match=message):
        check_cyclonedx_sbom.validate_sbom(path)


def test_validate_sbom_rejects_invalid_json(tmp_path: Path):
    path = tmp_path / "sbom.cyclonedx.json"
    path.write_text("not json", encoding="utf-8")

    with pytest.raises(ValueError, match="cannot read CycloneDX JSON"):
        check_cyclonedx_sbom.validate_sbom(path)
