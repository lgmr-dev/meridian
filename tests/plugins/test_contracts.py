import hashlib
import json
from pathlib import Path

import httpx
import pytest

from server.plugins import cli, contract
from tests.plugins.test_conformance import _launch

ROOT = Path(__file__).resolve().parents[2] / "contracts"
FILES = {
    "plugin-runtime": ROOT / "plugin-runtime" / "v1" / "openapi.json",
    "tax": ROOT / "tax" / "v1" / "openapi.json",
    "market-data": ROOT / "market-data" / "v1" / "openapi.json",
}


def _text(path: Path) -> bytes:
    return path.read_bytes().replace(b"\r\n", b"\n")


def _revision(family: str) -> str:
    runtime = _text(FILES["plugin-runtime"])
    if family == "plugin-runtime":
        return hashlib.sha256(runtime).hexdigest()
    return hashlib.sha256(runtime + _text(FILES[family])).hexdigest()


@pytest.mark.parametrize("family", sorted(FILES))
def test_each_revision_id_is_the_hash_of_its_contract_text(family):
    stated = json.loads((ROOT / family / "v1" / "contract.json").read_text(encoding="utf-8"))
    assert stated == {"family": family, "contract_version": "1.0.0", "status": "frozen", "revision": _revision(family)}
    if family == "plugin-runtime":
        assert stated["revision"] == contract.RUNTIME_REVISION
    else:
        host = contract.FAMILY_CONTRACTS[family]
        assert (host.status, host.revision) == (stated["status"], stated["revision"])


def _resolve(document_path: Path, reference: str) -> object:
    file_part, _, pointer = reference.partition("#")
    target = (document_path.parent / file_part).resolve() if file_part else document_path
    node = json.loads(target.read_text(encoding="utf-8"))
    for part in [p for p in pointer.split("/") if p]:
        node = node[part.replace("~1", "/").replace("~0", "~")]
    return node


def _references(node):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref":
                yield value
            else:
                yield from _references(value)
    elif isinstance(node, list):
        for value in node:
            yield from _references(value)


@pytest.mark.parametrize("family", sorted(FILES))
def test_each_contract_is_openapi_3_1_with_resolvable_references(family):
    document = json.loads(FILES[family].read_text(encoding="utf-8"))
    assert document["openapi"] == "3.1.0"
    assert document["info"]["license"]["identifier"] == "Apache-2.0"
    for reference in _references(document):
        assert _resolve(FILES[family], reference) is not None, reference


def _content(document_path: Path, node: dict) -> str:
    if "$ref" in node:
        node = _resolve(document_path, node["$ref"])
    (media_type,) = node["content"]
    return media_type


@pytest.mark.parametrize("family", ["tax", "market-data"])
def test_the_operations_of_each_family_equal_the_host_table(family):
    document = json.loads(FILES[family].read_text(encoding="utf-8"))
    operations = {}
    for path, item in document["paths"].items():
        ((method, operation),) = item.items()
        assert method == "post"
        assert path == contract.operation_path(operation["operationId"])
        assert "default" in operation["responses"]
        request = _content(FILES[family], operation["requestBody"])
        response = _content(FILES[family], operation["responses"]["200"])
        assert contract.operation_media_types(family, operation["operationId"]) == (request, response)
        operations[operation["operationId"]] = path
    assert set(operations) == set(contract.OPERATIONS[family])
    assert set(contract.MEDIA_TYPES.get(family, {})) <= set(operations)
    assert set(contract.RESPONSE_LIMITS.get(family, {})) <= set(operations)
    assert set(contract.MEDIA_TYPES) | set(contract.RESPONSE_LIMITS) <= set(contract.OPERATIONS)


def test_the_example_presentation_uses_each_section_kind_once_or_more():
    example = json.loads((ROOT / "tax" / "v1" / "examples" / "presentation.json").read_text(encoding="utf-8"))
    kinds = {section["kind"] for view in example["views"] for section in view["sections"]}
    tax = json.loads(FILES["tax"].read_text(encoding="utf-8"))
    declared = {
        tax["components"]["schemas"][ref["$ref"].rsplit("/", 1)[1]]["properties"]["kind"]["const"]
        for ref in tax["components"]["schemas"]["Section"]["oneOf"]
    }
    assert len(declared) == 10
    assert kinds == declared


def _schema(family: str, name: str) -> dict:
    return json.loads(FILES[family].read_text(encoding="utf-8"))["components"]["schemas"][name]


def test_a_row_key_kind_is_each_value_kind_except_enum():
    row_key_kind = _schema("tax", "InputField")["properties"]["row_keys"]["items"]["properties"]["kind"]
    kinds = _resolve(FILES["tax"], row_key_kind["$ref"])["enum"]
    assert set(kinds) == set(_schema("tax", "ValueKind")["enum"]) - {"enum"}


def test_the_runtime_schemas_match_the_keys_that_the_host_reads_and_writes(installed):
    assert set(_schema("plugin-runtime", "PluginJson")["required"]) == cli.PLUGIN_JSON_KEYS
    assert set(_schema("plugin-runtime", "Column")["required"]) == {"name", "type", "unit", "nullable"}
    assert set(_schema("plugin-runtime", "Column")["properties"]["type"]["enum"]) == {
        "date",
        "timestamp",
        "decimal",
        "integer",
        "string",
        "boolean",
    }
    ready = {key for option in _schema("plugin-runtime", "ReadyLine")["oneOf"] for key in option["required"]}
    assert ready == {"port", "error"}
    process, token, ready = _launch(installed)
    try:
        manifest = httpx.get(
            f"http://127.0.0.1:{ready['port']}/v1/manifest",
            headers={"Authorization": f"Bearer {token}"},
            trust_env=False,
        ).json()
    finally:
        process.kill()
        process.wait()
    assert set(manifest) == set(_schema("plugin-runtime", "Manifest")["required"])
    assert set(manifest["capabilities"]) == set(_schema("plugin-runtime", "Capabilities")["required"])
    received = json.loads((installed.cache_dir("meridian-fixture-market") / "received.json").read_text())
    assert set(received["handshake"]) | {"token"} == set(_schema("plugin-runtime", "HandshakeLine")["required"])
