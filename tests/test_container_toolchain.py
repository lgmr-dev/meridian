from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
CONTAINER_FILES = [
    "Dockerfile.toolchain",
    "compose.yaml",
    "compose.owner.yaml",
    "compose.owner.linux.yaml",
    ".devcontainer/devcontainer.json",
    ".dockerignore",
    "docs/setup/container.md",
    "docs/setup/contributor.md",
    "Makefile",
    "tools/container-entrypoint.sh",
    "tools/container-ci-clean.sh",
    "tools/seed_demo_data.py",
]
FORBIDDEN_PRIVATE_PATH_FRAGMENTS = (
    "/Users/",
    "CloudStorage",
    "GoogleDrive-",
    "Library/CloudStorage",
)


def _read_repo_file(relative_path: str) -> str:
    return (ROOT / relative_path).read_text()


@pytest.mark.parametrize("with_artifacts", [False, True])
def test_browser_layout_command_handles_optional_artifact_mount(tmp_path, with_artifacts):
    commands = tmp_path / "docker-arguments"
    docker = tmp_path / "docker"
    docker.write_text(
        "#!/bin/sh\n"
        'if [ "$1" = run ]; then printf "%s\\n" "$@" > "$DOCKER_ARGUMENTS"; fi\n'
        'if [ "$1 $2 $3" = "compose ps --quiet" ]; then ' + "printf '%064d\\n' 0; fi\n"
    )
    docker.chmod(0o700)
    env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}", "DOCKER_ARGUMENTS": str(commands)}
    env.pop("MERIDIAN_BROWSER_ARTIFACT_DIR", None)
    artifact_dir = tmp_path / "browser artifacts"
    if with_artifacts:
        artifact_dir.mkdir()
        env["MERIDIAN_BROWSER_ARTIFACT_DIR"] = str(artifact_dir)
    completed = subprocess.run(
        ["/bin/bash", str(ROOT / "tools/browser-layout-check.sh")],
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    arguments = commands.read_text().splitlines()
    assert arguments[:2] == ["run", "--rm"]
    mount = f"{artifact_dir}:/tmp/meridian-playwright-results"
    assert (mount in arguments) is with_artifacts
    assert "" not in arguments
    assert "playwright" in arguments
    project = arguments[arguments.index("--name") + 1].removesuffix("-browser")
    assert project.startswith("meridian-layout-")
    assert f"meridian.browser-layout.project={project}" in arguments
    assert f"meridian.browser-layout.workspace={ROOT}" in arguments


def _run_browser_layout_with_stateful_docker(tmp_path, *, browser_outlives_cli: bool, down_fails: bool = False):
    state = tmp_path / "state"
    state.mkdir()
    log = tmp_path / "docker-log"
    docker = tmp_path / "docker"
    docker.write_text(
        "#!/bin/sh\n"
        'printf "%s\\n" "$*" >> "$DOCKER_LOG"\n'
        'case "$1" in\n'
        "  run)\n"
        '    if [ -n "$BROWSER_OUTLIVES_CLI" ]; then : > "$STATE/browser"; exit 137; fi\n'
        "    exit 0 ;;\n"
        '  ps) if [ -e "$STATE/browser" ]; then echo 0123456789ab; fi; exit 0 ;;\n'
        '  rm) rm -f "$STATE/browser"; exit 0 ;;\n'
        "esac\n"
        'case "$*" in\n'
        "  \"compose ps --quiet meridian\") printf '%064d\\n' 0 ;;\n"
        '  *"down --volumes --remove-orphans"*)\n'
        '    if [ -n "$DOWN_FAILS" ] || [ -e "$STATE/browser" ]; then\n'
        '      echo "Error response from daemon: volume is in use" >&2; exit 1\n'
        "    fi ;;\n"
        "esac\n"
        "exit 0\n"
    )
    docker.chmod(0o700)
    env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}", "DOCKER_LOG": str(log), "STATE": str(state)}
    env.pop("MERIDIAN_BROWSER_ARTIFACT_DIR", None)
    if browser_outlives_cli:
        env["BROWSER_OUTLIVES_CLI"] = "1"
    if down_fails:
        env["DOWN_FAILS"] = "1"
    completed = subprocess.run(
        ["/bin/bash", str(ROOT / "tools/browser-layout-check.sh")],
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )
    return completed, log.read_text().splitlines(), state


def test_browser_layout_cleanup_removes_a_browser_container_that_outlived_its_client(tmp_path):
    completed, calls, state = _run_browser_layout_with_stateful_docker(tmp_path, browser_outlives_cli=True)

    assert completed.returncode == 137
    run = next(call.split() for call in calls if call.startswith("run "))
    browser = run[run.index("--name") + 1]
    project = browser.removesuffix("-browser")
    removal = calls.index(f"rm --force {browser}")
    teardown = next(i for i, call in enumerate(calls) if call.endswith("compose down --volumes --remove-orphans"))
    assert calls.index(f"ps --all --quiet --filter label=meridian.browser-layout.project={project}") < removal
    assert removal < teardown
    assert not (state / "browser").exists()
    assert "cleanup of" not in completed.stderr


def test_browser_layout_cleanup_skips_removal_when_the_browser_exited(tmp_path):
    completed, calls, _ = _run_browser_layout_with_stateful_docker(tmp_path, browser_outlives_cli=False)

    assert completed.returncode == 0, completed.stderr
    assert not any(call.startswith("rm ") for call in calls)
    assert calls[-1].endswith("compose down --volumes --remove-orphans")


def test_browser_layout_cleanup_reports_a_failed_teardown_without_changing_the_result(tmp_path):
    completed, _, _ = _run_browser_layout_with_stateful_docker(tmp_path, browser_outlives_cli=False, down_fails=True)

    assert completed.returncode == 0
    assert "[browser-layout] cleanup of meridian-layout-" in completed.stderr
    assert "volume is in use" in completed.stderr


def test_container_files_do_not_reference_private_host_data_paths():
    combined = "\n".join(_read_repo_file(path) for path in CONTAINER_FILES)

    for fragment in FORBIDDEN_PRIVATE_PATH_FRAGMENTS:
        assert fragment not in combined


def test_toolchain_image_pins_runtimes_and_bakes_no_repo_deps():
    df = _read_repo_file("Dockerfile.toolchain")
    python_pin = _read_repo_file(".python-version").strip()

    assert f"FROM python:{python_pin}-bookworm@sha256:" in df
    assert "ARG NODE_VERSION=26.13.1" in df
    assert "sha256sum -c -" in df
    assert "gosu" in df
    assert "COPY" not in df
    assert "pip install" not in df
    assert "npm ci" not in df
    assert "requirements" not in df

    makefile = _read_repo_file("Makefile")
    assert "install-locked:" in makefile
    assert "pip install --require-hashes -r requirements-dev.lock" in makefile
    assert "npm ci" in makefile


def test_local_container_and_ci_build_the_toolchain_from_source():
    compose = _read_repo_file("compose.yaml")
    ci = _read_repo_file(".github/workflows/ci.yml")
    clean = _read_repo_file("tools/container-ci-clean.sh")
    browser = _read_repo_file("tools/browser-layout-check.sh")
    makefile = _read_repo_file("Makefile")

    assert "dockerfile: Dockerfile.toolchain" in compose
    assert "image: meridian-ci-toolchain:local" in compose
    assert "ghcr.io" not in compose + ci
    assert 'browser-layout-check.sh" --with-ci' in clean
    assert "make install-locked && make ci && make seed-demo-data" in browser
    assert "compose.e2e.yaml" in browser
    assert "tests/e2e/strategy-live-api.spec.js" in browser
    assert '--network "container:$app_container"' in browser
    assert "E2E_BASE_URL=http://127.0.0.1:$vite_port" in browser
    assert '-v "$repo_root:/workspace:ro"' in browser
    assert "--output=/tmp/meridian-playwright-results" in browser
    assert 'docker compose run --rm meridian bash -c "make install-locked && make ci"' in makefile


def test_playwright_image_matches_the_locked_playwright_test_version():
    locked = json.loads(_read_repo_file("package-lock.json"))["packages"]["node_modules/@playwright/test"]["version"]
    browser = _read_repo_file("tools/browser-layout-check.sh")
    tags = re.findall(r"mcr\.microsoft\.com/playwright:v([0-9.]+)-noble@sha256:[0-9a-f]{64}", browser)
    assert tags == [locked]


def test_compose_uses_container_data_volume_by_default():
    compose = yaml.safe_load(_read_repo_file("compose.yaml"))
    service = compose["services"]["meridian"]
    environment = service["environment"]

    assert service["user"] == "root"
    assert service["entrypoint"] == [
        "bash",
        "/workspace/tools/container-entrypoint.sh",
    ]
    assert environment["DATA_DIR"] == "/workspace/.container-data"
    assert environment["HOST_UID"] == "${HOST_UID:-1000}"
    assert environment["HOST_GID"] == "${HOST_GID:-1000}"
    assert "make dev" in service["command"][-1]
    assert 'API_HOST="$$API_HOST"' in service["command"][-1]
    assert "meridian-data:/workspace/.container-data" in service["volumes"]
    assert service["ports"] == [
        "127.0.0.1:${API_PORT:-8000}:${API_PORT:-8000}",
        "127.0.0.1:${VITE_PORT:-5173}:${VITE_PORT:-5173}",
    ]

    serialized = json.dumps(service, sort_keys=True)
    for fragment in FORBIDDEN_PRIVATE_PATH_FRAGMENTS:
        assert fragment not in serialized


def test_vite_polling_is_environment_gated():
    vite_config = _read_repo_file("vite.config.js")

    assert 'usePolling: process.env.VITE_USE_POLLING === "1"' in vite_config
    assert "interval: 300" in vite_config
    assert 'optimizeDeps: { entries: ["index.html"] }' in vite_config
    assert "process.env.VITE_API_PROXY_TARGET" in vite_config
    assert 'const E2E_COMPOSE = process.env.VITE_E2E_COMPOSE === "1"' in vite_config
    assert "changeOrigin: E2E_COMPOSE" in vite_config
    assert 'allowedHosts: ["meridian"]' in vite_config
    assert 'proxyReq.setHeader("origin", E2E_LOOPBACK_ORIGIN)' in vite_config
    assert '"tests/e2e/**"' in vite_config
    assert "const BUILD_CHUNK_BUDGET_KB = 1500" in vite_config
    assert '"stock-selection"' in vite_config
    assert "name: featureChunkName" in vite_config
    compose = _read_repo_file("compose.yaml")
    assert "VITE_E2E_COMPOSE: ${VITE_E2E_COMPOSE:-0}" in compose


def test_browser_gate_avoids_dev_polling_without_changing_development():
    development = yaml.safe_load(_read_repo_file("compose.yaml"))["services"]["meridian"]
    browser = yaml.safe_load(_read_repo_file("compose.e2e.yaml"))

    assert development["environment"]["VITE_USE_POLLING"] == "1"
    assert development["environment"]["WATCHFILES_FORCE_POLLING"] == "1"
    assert browser["services"]["meridian"]["environment"]["VITE_USE_POLLING"] == "0"
    assert browser["services"]["meridian"]["environment"]["WATCHFILES_FORCE_POLLING"] == "false"
    assert browser["networks"]["default"]["internal"] is True


def test_owner_compose_routes_ui_to_host_without_mounting_private_data():
    owner = _read_repo_file("compose.owner.yaml")
    dev_script = _read_repo_file("tools/dev-container.sh")

    assert "VITE_API_PROXY_TARGET: http://host.docker.internal:" in owner
    assert 'MERIDIAN_SKIP_DATA_DIR: "1"' in owner
    assert "ports: !override" in owner
    assert "volumes: !override" in owner
    assert "/workspace/.container-data" not in owner
    assert '"$repo_root/.venv/bin/uvicorn" server.api:app' in dev_script
    assert 'resolved_data_dir" != "$owner_data_dir"' in dev_script
    assert "compose_args=(-f compose.yaml -f compose.owner.yaml)" in dev_script


def test_container_entrypoint_prepares_volumes_before_dropping_privileges():
    entrypoint = _read_repo_file("tools/container-entrypoint.sh")

    assert "ensure_owned_dir /workspace/.venv" in entrypoint
    assert "ensure_owned_dir /workspace/node_modules" in entrypoint
    assert "ensure_owned_dir /workspace/.container-data" in entrypoint
    assert 'current_owner="$(stat -c \'%u:%g\' "$path")"' in entrypoint
    assert 'rm -f "$path/.meridian-owner"' in entrypoint
    assert 'owner_marker="$path/.meridian-owner"' not in entrypoint
    assert '[[ "${MERIDIAN_SKIP_DATA_DIR:-}" != "1" ]]' in entrypoint
    assert 'ensure_tmp_dir "${RUFF_CACHE_DIR:-/tmp/ruff-cache}"' in entrypoint
    assert 'exec gosu "$run_uid:$run_gid" "$@"' in entrypoint


def test_private_runtime_surfaces_are_not_tracked():
    tracked_result = subprocess.run(
        ["git", "ls-files"],
        cwd=ROOT,
        text=True,
        capture_output=True,
    )

    forbidden_exact = {
        "compose.override.yaml",
        ".container-data",
        ".meridian",
        ".meridian-playwright-profile",
    }
    forbidden_prefixes = (
        ".container-data/",
        ".meridian/",
        ".meridian-playwright-profile/",
    )

    if tracked_result.returncode == 0:
        candidates = tracked_result.stdout.splitlines()
    elif "not a git repository" in tracked_result.stderr:
        pytest.skip(
            "git metadata is unavailable in this local checkout shape; "
            "host and GitHub runs verify tracked runtime surfaces"
        )
    else:
        raise AssertionError(tracked_result.stderr)

    for path in candidates:
        assert path not in forbidden_exact
        assert not path.startswith(forbidden_prefixes)


def test_owner_overlay_disables_test_origin_rewriting():
    owner = _read_repo_file("compose.owner.yaml")
    assert 'VITE_E2E_COMPOSE: "0"' in owner
    assert "VITE_E2E_COMPOSE: ${" not in owner


def test_linux_owner_overlay_keeps_strict_loopback_without_data_mounts():
    overlay = _read_repo_file("compose.owner.linux.yaml")
    assert "network_mode: host" in overlay
    assert "ports: !override []" in overlay
    assert "VITE_HOST: 127.0.0.1" in overlay
    assert 'npm run dev:ui -- --host "$$VITE_HOST" --port "$$VITE_PORT" --strictPort' in overlay
    assert "VITE_E2E_COMPOSE" not in overlay
    assert "VITE_API_PROXY_TARGET: http://127.0.0.1:${API_PORT:-8000}" in overlay
    assert "volumes:" not in overlay
    assert "DATA_DIR:" not in overlay
