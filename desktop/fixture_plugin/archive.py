"""Package the fixture plug-in as a release archive of the plugin-runtime contract.

Run from the repository root:
  python -m desktop.fixture_plugin.archive --family tax --payload <dir> --out <dir>
  python -m desktop.fixture_plugin.archive --family market-data --script --python <interpreter> --out <dir>
"""

import argparse
import hashlib
import json
import shutil
import sys
import tarfile
import tempfile
from pathlib import Path

from server.plugins import contract, inventory
from server.plugins.cli import host_target

ROOT = Path(__file__).resolve().parents[2]
VERSION = "1.0.0"
BINDINGS = {"tax": {"territory": "ZZ"}, "market-data": {"provider_id": "fixture"}}
IDS = {"tax": "meridian-fixture-tax", "market-data": "meridian-fixture-market"}
GRANTS = {"tax": ["tax_dir", "plugin_cache"], "market-data": ["plugin_cache"]}
CONTRACT_FILES = {
    "tax": ["plugin-runtime/v1/openapi.json", "tax/v1/openapi.json", "tax/v1/examples/presentation.json"],
    "market-data": ["plugin-runtime/v1/openapi.json", "market-data/v1/openapi.json"],
}


def stage(family: str, root: Path, payload: Path | None, python: str | None) -> list[str]:
    bin_dir = root / "bin"
    if payload is not None:
        shutil.copytree(payload, bin_dir / "fixture-plugin", symlinks=True)
        command = ["bin/fixture-plugin/fixture-plugin", "plugin.json"]
    else:
        bin_dir.mkdir(parents=True)
        shutil.copy2(Path(__file__).with_name("fixture_plugin.py"), bin_dir / "fixture_plugin.py")
        wrapper = bin_dir / "fixture-plugin"
        wrapper.write_text(
            f'#!/bin/sh\nunset PWD\nexec "{python}" "$(dirname "$0")/fixture_plugin.py" "$@"\n', encoding="utf-8"
        )
        wrapper.chmod(0o755)
        command = ["bin/fixture-plugin", "plugin.json"]
    for relative in CONTRACT_FILES[family]:
        target = root / "contracts" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / "contracts" / relative, target)
    return command


def build(family: str, out: Path, payload: Path | None = None, python: str | None = None) -> tuple[Path, str]:
    plugin_contract = contract.FAMILY_CONTRACTS[family]
    target = host_target()
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch) / "version"
        root.mkdir()
        command = stage(family, root, payload, python)
        plugin = {
            "id": IDS[family],
            "version": VERSION,
            "target": target,
            "family": family,
            "binding": BINDINGS[family],
            "contract_version": "1.0.0",
            "contract_revision": plugin_contract.revision,
            "command": command,
            "grants": GRANTS[family],
            "credentials": {},
            "external_tools": [],
        }
        (root / "plugin.json").write_text(json.dumps(plugin, indent=2) + "\n", encoding="utf-8")
        (root / inventory.SUMS_NAME).write_bytes(inventory.build_sums(root))
        out.mkdir(parents=True, exist_ok=True)
        archive = out / f"{IDS[family]}-{VERSION}-{target}.tar.gz"
        with tarfile.open(archive, "w:gz") as bundle:
            for path in sorted(root.rglob("*")):
                bundle.add(path, arcname=path.relative_to(root).as_posix(), recursive=False)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    return archive, digest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--family", choices=sorted(IDS), required=True)
    parser.add_argument("--out", type=Path, required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--payload", type=Path, help="PyInstaller one-folder output of fixture_plugin.py")
    source.add_argument("--script", action="store_true", help="Run fixture_plugin.py with --python")
    parser.add_argument("--python", help="Interpreter for --script")
    args = parser.parse_args()
    if args.script and not args.python:
        parser.error("--script needs --python")
    archive, digest = build(args.family, args.out, args.payload, args.python)
    print(f"{archive} {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
