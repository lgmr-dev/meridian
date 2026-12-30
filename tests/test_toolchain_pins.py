from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml
from yaml.constructor import ConstructorError

ROOT = Path(__file__).resolve().parents[1]
CI_WORKFLOW = ".github/workflows/ci.yml"


class UniqueKeyLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        mapping = {}
        for key_node, value_node in node.value:
            key = self.construct_object(key_node, deep=deep)
            if key in mapping:
                raise ConstructorError(
                    "while constructing a mapping",
                    node.start_mark,
                    f"found duplicate key {key!r}",
                    key_node.start_mark,
                )
            mapping[key] = self.construct_object(value_node, deep=deep)
        return mapping


def _read(relative_path: str) -> str:
    return (ROOT / relative_path).read_text(encoding="utf-8")


def _read_pin(relative_path: str) -> str:
    value = _read(relative_path).strip()
    assert re.fullmatch(r"\d+\.\d+\.\d+", value), f"{relative_path} must contain an exact semver pin"
    return value


def _match(pattern: str, text: str, label: str) -> re.Match[str]:
    match = re.search(pattern, text, re.MULTILINE)
    assert match is not None, f"Missing {label}"
    return match


def _load_workflow_unique(relative_path: str) -> dict:
    return yaml.load(_read(relative_path), Loader=UniqueKeyLoader)


def _all_workflows() -> dict[str, str]:
    wf_dir = ROOT / ".github" / "workflows"
    return {p.name: str(p.relative_to(ROOT)) for p in sorted(wf_dir.glob("*.yml"))}


def test_python_pin_matches_dockerfile_and_hosted_ci():
    python_pin = _read_pin(".python-version")
    dockerfile = _read("Dockerfile.toolchain")
    docker_python = _match(
        r"^FROM\s+python:(\d+\.\d+\.\d+)-bookworm\b",
        dockerfile,
        "Dockerfile Python base image pin",
    ).group(1)

    assert python_pin == docker_python

    ci = _read(CI_WORKFLOW)
    assert f'python-version: "{python_pin.rpartition(".")[0]}"' in ci


def test_node_pin_matches_dockerfile():
    node_pin = _read_pin(".nvmrc")
    dockerfile = _read("Dockerfile.toolchain")
    docker_node = _match(
        r"^ARG\s+NODE_VERSION=(\d+\.\d+\.\d+)\s*$",
        dockerfile,
        "Dockerfile NODE_VERSION pin",
    ).group(1)

    assert node_pin == docker_node


def test_rust_toolchain_pin_is_exact():
    rust_toolchain = _read("rust-toolchain.toml")
    channel = _match(
        r"^\s*channel\s*=\s*\"([^\"]+)\"\s*$",
        rust_toolchain,
        "Rust toolchain channel",
    ).group(1)
    assert re.fullmatch(r"\d+\.\d+\.\d+", channel), f"rust-toolchain.toml must pin an exact version, got {channel!r}"


def test_tauri_cli_pin_is_exact_and_shared_by_every_native_build_entrypoint():
    tauri_pin = _read_pin("desktop/tauri-cli.version")
    consumers = (
        "Makefile.desktop",
        ".github/workflows/desktop-macos.yml",
        ".github/workflows/desktop-linux.yml",
        "tools/provision-desktop-runner.sh",
    )

    for path in consumers:
        text = _read(path)
        assert "desktop/tauri-cli.version" in text, f"{path} does not consume the canonical Tauri CLI pin"
        assert f'tauri_pin="{tauri_pin}"' not in text
        assert f'TAURI_PIN="{tauri_pin}"' not in text


def test_no_deprecated_action_majors():
    blob = "\n".join(_read(path) for path in _all_workflows().values())
    assert not re.search(r"actions/(checkout|setup-python|setup-node|upload-artifact)@[^\s#]+\s+#\s+v[45]\b", blob), (
        "a workflow still references a deprecated v4/v5 action major"
    )


def test_unique_key_loader_rejects_duplicate_mapping_keys():
    duplicate = """
name: duplicate-key-smoke
jobs:
  build:
    steps:
      - name: Set up Rust
        with:
          toolchain: "1.96.0"
        with:
          targets: ${{ matrix.target }}
"""
    with pytest.raises(ConstructorError):
        yaml.load(duplicate, Loader=UniqueKeyLoader)


def test_no_runner_context_at_job_or_workflow_scope():
    for name, path in _all_workflows().items():
        wf = _load_workflow_unique(path)

        def _scan(node, where):
            offenders = []
            if isinstance(node, dict):
                for key in ("env", "if"):
                    val = node.get(key)
                    if isinstance(val, str):
                        blob = val
                    elif isinstance(val, dict):
                        blob = " ".join(f"{k}={v}" for k, v in val.items())
                    else:
                        blob = ""
                    if re.search(r"\brunner\.", blob):
                        offenders.append(f"{where}.{key}")
            return offenders

        bad = _scan(wf, f"{name}:workflow")
        for job_name, job in (wf.get("jobs") or {}).items():
            bad += _scan(job, f"{name}:job[{job_name}]")
        assert not bad, f"`runner` context used outside step scope (invalid): {bad}"
