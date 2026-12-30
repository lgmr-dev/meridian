import json
import os
from pathlib import Path

import pytest

from server.plugins import inventory, paths, registry
from server.plugins.table import decode_table

ENTRY = {
    "id": "meridian-provider-example",
    "family": "market-data",
    "binding": {"provider_id": "example"},
    "contract_version": "1.0.0",
    "contract_revision": "r1",
    "version": "1.0.0",
    "command": ["/opt/example/bin/plugin"],
    "url": None,
    "token_file": None,
    "inventory_sha256": "0" * 64,
    "grants": ["plugin_cache"],
    "credentials": {"api_key": {"secret": "example_api_key", "env": "EXAMPLE_API_KEY"}},
    "confirmed": None,
}


def _write(path, plugins, schema_version=1):
    path.write_text(json.dumps({"schema_version": schema_version, "plugins": plugins}), encoding="utf-8")


def _confirmed(entry):
    return {**entry, "confirmed": {"at": "2026-01-01T00:00:00Z", "entry_sha256": registry.entry_sha256(entry)}}


@pytest.fixture
def registry_file(tmp_path, monkeypatch):
    path = tmp_path / "plugins" / "registry.json"
    path.parent.mkdir()
    monkeypatch.setenv(paths.REGISTRY_ENV, str(path))
    return path


def test_the_entry_hash_has_a_fixed_canonical_form():
    assert registry.entry_sha256(ENTRY) == "c185d3d9623759043a0f00b8e77b8b2bf0df29acc1818b41af87d5a9d47c6e93"


def test_a_confirmed_entry_is_confirmed_and_an_edit_removes_the_confirmation(registry_file):
    edited = {**_confirmed(ENTRY), "grants": []}
    other = {**ENTRY, "id": "other", "binding": {"provider_id": "other"}}
    _write(registry_file, [_confirmed(ENTRY), {**edited, "id": "edited", "binding": {"provider_id": "edited"}}, other])
    entries = registry.read_registry().entries
    assert entries[ENTRY["id"]].confirmed
    assert not entries["edited"].confirmed
    assert not entries["other"].confirmed


@pytest.mark.parametrize(
    "change",
    [
        {"id": "Bad_Id"},
        {"version": "1.0"},
        {"family": "weather"},
        {"binding": {"territory": "DE"}},
        {"command": ["relative/plugin"]},
        {"url": "http://127.0.0.1:9000", "token_file": "/tmp/token"},
        {"command": None, "url": "http://192.0.2.1:9000", "token_file": "/tmp/token", "inventory_sha256": None},
        {"grants": ["tax_dir"]},
        {"grants": [{}]},
        {"command": None, "url": "https://127.0.0.1:9000", "token_file": "/tmp/token", "inventory_sha256": None},
        {"command": None, "url": "http://127.0.0.1", "token_file": "/tmp/token", "inventory_sha256": None},
        {"command": None, "url": "http://[", "token_file": "/tmp/token", "inventory_sha256": None},
        {"command": ["/opt/example/bin/plugin", "a\x00b"]},
        {"command": ["/opt/example/bin/plugin", "\ud800"]},
        {"command": None, "url": "http://127.0.0.1:9000", "token_file": "/tmp/to\x00ken", "inventory_sha256": None},
        {"inventory_sha256": None},
        {"extra": True},
    ],
)
def test_an_invalid_entry_is_left_out(registry_file, change):
    _write(registry_file, [_confirmed({**ENTRY, **change})])
    snapshot = registry.read_registry()
    assert snapshot.valid
    assert snapshot.entries == {}


def test_an_invalid_entry_leaves_the_valid_entries(registry_file):
    other = {**ENTRY, "id": "other", "binding": {"provider_id": "other"}, "grants": [{}]}
    _write(registry_file, [_confirmed(ENTRY), other])
    assert list(registry.read_registry().entries) == [ENTRY["id"]]


def test_two_entries_with_one_binding_are_both_left_out(registry_file):
    _write(registry_file, [_confirmed(ENTRY), _confirmed({**ENTRY, "id": "second"})])
    assert registry.read_registry().entries == {}


@pytest.mark.parametrize(
    "content",
    [
        "{",
        json.dumps({"schema_version": 2, "plugins": []}),
        json.dumps({"schema_version": True, "plugins": []}),
        "[]",
        "[" * 100000 + "]" * 100000,
        '{"schema_version": ' + "1" * 5000 + ', "plugins": []}',
    ],
    ids=["truncated", "unknown_version", "boolean_version", "array", "deep", "huge_integer"],
)
def test_a_registry_that_does_not_parse_disables_all_entries(registry_file, content):
    registry_file.write_text(content, encoding="utf-8")
    assert not registry.read_registry().valid


def test_no_registry_file_gives_no_entries_and_creates_nothing(registry_file):
    snapshot = registry.read_registry()
    assert snapshot.valid and snapshot.entries == {}
    assert list(registry_file.parent.iterdir()) == []


def test_a_relative_registry_path_disables_the_registry(monkeypatch):
    monkeypatch.setenv(paths.REGISTRY_ENV, "relative/registry.json")
    assert not registry.read_registry().valid


def test_a_data_directory_inside_the_plugin_home_is_refused(registry_file, tmp_path):
    home = registry_file.parent
    assert paths.is_inside_plugin_home(home)
    assert paths.is_inside_plugin_home(home / "data")
    assert not paths.is_inside_plugin_home(tmp_path / "data")
    with pytest.raises(RuntimeError):
        paths.refuse_data_dir_inside_plugin_home(home / "x" / ".." / "data")


def test_inventory_differences_name_each_changed_path(tmp_path):
    root = tmp_path / "version"
    (root / "bin").mkdir(parents=True)
    (root / "bin" / "tool").write_bytes(b"tool")
    os.symlink("tool", root / "bin" / "alias")
    sums = inventory.build_sums(root)
    assert sums.decode() == (f"link:tool  bin/alias\n{inventory.file_sha256(root / 'bin' / 'tool')}  bin/tool\n")
    (root / "SHA256SUMS").write_bytes(sums)
    digest = inventory.file_sha256(root / "SHA256SUMS")
    assert inventory.differences(root, digest) == []
    (root / "bin" / "alias").unlink()
    os.symlink("../bin/tool", root / "bin" / "alias")
    (root / "extra").write_bytes(b"")
    assert inventory.differences(root, digest) == ["extra", "bin/alias"]
    assert inventory.differences(root, "f" * 64) == ["SHA256SUMS"]


def test_an_unreadable_installed_file_is_a_difference(tmp_path):
    root = tmp_path / "version"
    root.mkdir()
    (root / "payload").write_bytes(b"x")
    (root / "SHA256SUMS").write_bytes(inventory.build_sums(root))
    digest = inventory.file_sha256(root / "SHA256SUMS")
    (root / "payload").chmod(0)
    try:
        assert inventory.differences(root, digest) == ["payload"]
    finally:
        (root / "payload").chmod(0o600)


def test_a_link_that_leaves_the_version_directory_is_refused(tmp_path):
    root = tmp_path / "version"
    root.mkdir()
    os.symlink("../outside", root / "escape")
    with pytest.raises(inventory.InventoryError):
        inventory.build_sums(root)
    with pytest.raises(inventory.InventoryError):
        inventory.parse_sums(b"link:../../x  a/b\n")


def test_a_link_chain_that_leaves_the_version_directory_is_refused(tmp_path: Path) -> None:
    root = tmp_path / "plug" / "1.0.0"
    (root / "Versions" / "3").mkdir(parents=True)
    (root / "Versions" / "3" / "Python").write_bytes(b"python")
    os.symlink("3", root / "Versions" / "Current")
    os.symlink("Versions/Current/Python", root / "Python")
    (root / "SHA256SUMS").write_bytes(inventory.build_sums(root))
    assert inventory.differences(root, inventory.file_sha256(root / "SHA256SUMS")) == []
    os.symlink(".", root / "b")
    os.symlink("b/..", root / "a")
    with pytest.raises(inventory.InventoryError):
        inventory.build_sums(root)
    (root / "SHA256SUMS").write_bytes((root / "SHA256SUMS").read_bytes() + b"link:b/..  a\nlink:.  b\n")
    assert inventory.differences(root, inventory.file_sha256(root / "SHA256SUMS")) == ["a"]


def _table(rows, nullable=True):
    return {
        "columns": [
            {"name": "Date", "type": "date", "unit": None, "nullable": False},
            {"name": "Close", "type": "decimal", "unit": "USD", "nullable": nullable},
        ],
        "rows": rows,
    }


def test_the_table_decoder_keeps_plain_decimals_and_null():
    table = _table([["2025-01-02", "10000000000000000"], ["2025-01-03", "0.00001"], ["2025-01-06", None]])
    assert decode_table(table)["rows"][2][1] is None


@pytest.mark.parametrize("cell", ["", "1e16", "NaN", "1.", 1.5, "\u0661\u0662\u0663"])
def test_the_table_decoder_rejects_a_value_that_is_not_a_plain_decimal(cell):
    with pytest.raises(Exception, match="invalid decimal"):
        decode_table(_table([["2025-01-02", cell]]))


def test_the_table_decoder_rejects_a_column_type_that_is_not_a_string():
    table = _table([["2025-01-02", "1"]])
    table["columns"][1]["type"] = []
    with pytest.raises(Exception, match="unknown column type"):
        decode_table(table)


def test_the_table_decoder_rejects_null_in_a_non_nullable_column():
    with pytest.raises(Exception, match="non-nullable"):
        decode_table(_table([["2025-01-02", None]], nullable=False))
