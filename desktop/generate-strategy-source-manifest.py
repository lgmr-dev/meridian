#!/usr/bin/env python3
"""Generate and verify the Strategy source identity embedded in backend builds."""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import tempfile
from pathlib import Path
from typing import Any

MANIFEST_RELATIVE_PATH = Path("desktop/strategy-source-manifest.json")
REQUEST_ROOT = "server/features/strategy/routes.py"
WORKFLOW_ENGINES = {
    "backtest": ("server/features/strategy/backtest.py",),
    "optimize": ("server/features/strategy/optimizer.py",),
    "explore": ("server/features/strategy/clustering.py", "server/features/strategy/etf_trading_activity.py"),
}


def _module_source(project_root: Path, module: str) -> str | None:
    path = project_root.joinpath(*module.split("."))
    for candidate in (path.with_suffix(".py"), path / "__init__.py"):
        if candidate.is_file():
            return candidate.relative_to(project_root).as_posix()
    return None


def _imported_sources(project_root: Path, source: str) -> set[str]:
    found = set()
    for node in ast.walk(ast.parse((project_root / source).read_text(encoding="utf-8"), filename=source)):
        if isinstance(node, ast.ImportFrom):
            if node.level:
                raise RuntimeError(f"{source} uses a relative import; the manifest follows absolute imports only")
            if node.module and node.module.split(".")[0] == "server":
                for alias in node.names:
                    target = _module_source(project_root, f"{node.module}.{alias.name}")
                    found.add(target or _module_source(project_root, node.module))
        elif isinstance(node, ast.Import):
            found.update(
                _module_source(project_root, alias.name) for alias in node.names if alias.name.split(".")[0] == "server"
            )
    found.discard(None)
    return found


def _reached_sources(project_root: Path, roots: tuple[str, ...], blocked: frozenset[str]) -> set[str]:
    reached: set[str] = set()
    pending = list(roots)
    while pending:
        source = pending.pop()
        if source in reached or source in blocked:
            continue
        reached.add(source)
        pending.extend(_imported_sources(project_root, source))
        pending.extend(_parent_packages(project_root, source))
    return reached


def _parent_packages(project_root: Path, source: str) -> list[str]:
    parts = Path(source).parts[:-1]
    candidates = ("/".join((*parts[:depth], "__init__.py")) for depth in range(1, len(parts) + 1))
    return [candidate for candidate in candidates if (project_root / candidate).is_file()]


def workflow_sources(project_root: Path) -> dict[str, tuple[str, ...]]:
    sources = {}
    for workflow, engines in WORKFLOW_ENGINES.items():
        own = _reached_sources(project_root, engines, frozenset())
        others = (
            frozenset(engine for name, names in WORKFLOW_ENGINES.items() if name != workflow for engine in names) - own
        )
        reached = _reached_sources(project_root, (REQUEST_ROOT, *engines), others)
        python_sources = sorted(
            name for name in reached if not name.endswith("__init__.py") or (project_root / name).stat().st_size
        )
        sources[workflow] = tuple(python_sources)
    return sources


def _sha256_file(path: Path) -> str:
    data = path.read_bytes().replace(b"\r\n", b"\n")
    return hashlib.sha256(data).hexdigest()


def _canonical_sha256(value: Any) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def build_manifest(project_root: Path) -> dict[str, Any]:
    sources = workflow_sources(project_root)
    source_names = sorted({name for names in sources.values() for name in names})
    payload = {
        "schema_version": 1,
        "workflows": {workflow: list(names) for workflow, names in sorted(sources.items())},
        "files": {name: _sha256_file(project_root / name) for name in source_names},
    }
    return {**payload, "manifest_sha256": _canonical_sha256(payload)}


def render_manifest(project_root: Path) -> str:
    return json.dumps(build_manifest(project_root), indent=2, sort_keys=True, ensure_ascii=True) + "\n"


def verify_manifest(project_root: Path, manifest_path: Path | None = None) -> None:
    path = manifest_path or project_root / MANIFEST_RELATIVE_PATH
    expected = render_manifest(project_root)
    try:
        actual = path.read_text(encoding="utf-8")
    except FileNotFoundError as exc:
        raise RuntimeError(f"Strategy source manifest is missing: {path}") from exc
    if actual != expected:
        raise RuntimeError(
            "Strategy source manifest is stale; run "
            f"{MANIFEST_RELATIVE_PATH.parent}/generate-strategy-source-manifest.py"
        )


def write_manifest(project_root: Path, manifest_path: Path | None = None) -> Path:
    path = manifest_path or project_root / MANIFEST_RELATIVE_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    rendered = render_manifest(project_root)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        handle.write(rendered)
        temporary = Path(handle.name)
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail when the generated manifest is stale")
    args = parser.parse_args()
    project_root = Path(__file__).resolve().parents[1]
    if args.check:
        verify_manifest(project_root)
    else:
        write_manifest(project_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
