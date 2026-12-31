from __future__ import annotations

import json
import os
import runpy
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]


def test_capability_grants_no_js_shell_permissions():
    cap = json.loads((ROOT / "src-tauri/capabilities/default.json").read_text(encoding="utf-8"))
    perms = cap["permissions"]
    string_perms = {p for p in perms if isinstance(p, str)}

    assert "shell:allow-execute" not in string_perms
    assert "shell:allow-stdin-write" not in string_perms
    assert "shell:allow-spawn" not in string_perms
    assert "shell:default" not in string_perms
    assert not [p for p in perms if isinstance(p, dict) and str(p.get("identifier", "")).startswith("shell:")]
    assert "dialog:allow-open" not in string_perms

    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    assert "@tauri-apps/plugin-dialog" not in package["dependencies"]
    assert "@tauri-apps/api" in package["dependencies"]
    cargo = (ROOT / "src-tauri/Cargo.toml").read_text(encoding="utf-8")
    rust = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    assert "tauri-plugin-dialog" not in cargo
    assert "tauri_plugin_dialog::init" not in rust
    assert "tauri::RunEvent::Exit" in rust
    assert "stop_backend(" in rust

    conf = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    assert conf["productName"] == "Meridian"
    assert conf["identifier"] == "com.meridian.app"
    assert conf["bundle"]["externalBin"] == ["binaries/meridian-backend"]
    assert conf["app"]["windows"][0]["maximized"] is True
    csp = conf["app"]["security"]["csp"]
    assert "script-src 'self'" in csp
    assert "script-src 'self' 'unsafe-inline'" not in csp
    directives = dict(directive.strip().split(" ", 1) for directive in csp.split(";"))
    assert directives["connect-src"] == "'self' http://127.0.0.1:*"
    assert directives["img-src"] == "'self' data: blob:"

    desktop_env = (ROOT / ".env.desktop").read_text(encoding="utf-8")
    main = (ROOT / "src/main.jsx").read_text(encoding="utf-8")
    backend = (ROOT / "src/lib/backend.js").read_text(encoding="utf-8")
    assert "VITE_API_URL=http://127.0.0.1:18321" not in desktop_env
    assert "await resolveBackendUrl()" in main
    assert 'await import("./renderApp.jsx")' in main
    assert "return `http://127.0.0.1:${port}`" in backend
    assert "Desktop backend port discovery failed" in backend


def test_frontend_api_consumers_use_runtime_backend_url():
    direct_env_readers = {
        path.relative_to(ROOT).as_posix()
        for path in (ROOT / "src").rglob("*")
        if path.suffix in {".js", ".jsx"} and "import.meta.env.VITE_API_URL" in path.read_text(encoding="utf-8")
    }

    assert direct_env_readers == {"src/constants.js", "src/lib/backend.js"}


def test_macos_uses_bundled_onedir_backend_payload():
    mac_conf = json.loads((ROOT / "src-tauri/tauri.macos.conf.json").read_text(encoding="utf-8"))
    assert mac_conf["bundle"]["resources"] == {"../desktop/dist/meridian-backend/": "meridian-backend-bundle/"}

    spec = (ROOT / "desktop/meridian-backend.spec").read_text(encoding="utf-8")
    assert 'is_macos = sys.platform == "darwin"' in spec
    assert "exclude_binaries=True" in spec
    assert "coll = COLLECT(" in spec
    assert '(str(project_root / "server" / "stock_selection_identity.json"), "server")' in spec
    assert 'strategy_manifest_tools["verify_manifest"](project_root, strategy_manifest_path)' in spec
    assert '(str(strategy_manifest_path), "desktop")' in spec
    assert 'interpreter_options = [("X utf8", None, "OPTION")]' in spec
    assert spec.count("        interpreter_options,\n") == 2
    assert '"bs4"' in spec
    assert '"beautifulsoup4"' not in spec


def test_strategy_source_manifest_is_generated_from_current_sources():
    result = subprocess.run(
        [sys.executable, ROOT / "desktop/generate-strategy-source-manifest.py", "--check"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("changed", "stale"),
    [
        ("server/platform/market_data/provider.py", {"backtest", "optimize", "explore"}),
        ("server/plugins/market_adapter.py", {"backtest", "optimize", "explore"}),
        ("server/plugins/client.py", {"backtest", "optimize", "explore"}),
        ("server/features/strategy/optimizer.py", {"optimize"}),
        ("server/features/strategy/clustering.py", {"explore"}),
        ("server/features/budget/catalog.py", set()),
    ],
)
def test_a_source_change_changes_the_files_of_each_workflow_that_imports_it(tmp_path, changed, stale):
    manifest_tools = runpy.run_path(str(ROOT / "desktop/generate-strategy-source-manifest.py"))
    shutil.copytree(ROOT / "server", tmp_path / "server", ignore=shutil.ignore_patterns("__pycache__", "tests"))
    before = manifest_tools["build_manifest"](tmp_path)
    source = tmp_path / changed
    source.write_text(source.read_text(encoding="utf-8") + "\nCHANGED = True\n", encoding="utf-8")
    after = manifest_tools["build_manifest"](tmp_path)

    def workflow_hashes(manifest, workflow):
        return [manifest["files"][name] for name in manifest["workflows"][workflow]]

    changed_workflows = {
        workflow
        for workflow in before["workflows"]
        if workflow_hashes(before, workflow) != workflow_hashes(after, workflow)
    }
    assert changed_workflows == stale
    assert (before["manifest_sha256"] != after["manifest_sha256"]) is bool(stale)


def test_a_parent_package_initializer_with_code_is_a_strategy_source(tmp_path):
    manifest_tools = runpy.run_path(str(ROOT / "desktop/generate-strategy-source-manifest.py"))
    strategy = tmp_path / "server" / "features" / "strategy"
    strategy.mkdir(parents=True)
    for package in (tmp_path / "server", tmp_path / "server" / "features"):
        (package / "__init__.py").write_text("", encoding="utf-8")
    (strategy / "__init__.py").write_text("LIMIT = 1\n", encoding="utf-8")
    for name in ("routes.py", "backtest.py", "optimizer.py", "clustering.py", "etf_trading_activity.py"):
        (strategy / name).write_text("", encoding="utf-8")

    sources = manifest_tools["workflow_sources"](tmp_path)

    assert all("server/features/strategy/__init__.py" in names for names in sources.values())
    assert not any("server/__init__.py" in names for names in sources.values())


def test_strategy_source_hashing_is_newline_agnostic(tmp_path):
    manifest_tools = runpy.run_path(str(ROOT / "desktop/generate-strategy-source-manifest.py"))
    lf = tmp_path / "lf.py"
    crlf = tmp_path / "crlf.py"
    lf.write_bytes(b"a = 1\nb = 2\n")
    crlf.write_bytes(b"a = 1\r\nb = 2\r\n")
    assert manifest_tools["_sha256_file"](lf) == manifest_tools["_sha256_file"](crlf)


def test_strategy_source_manifest_failed_replace_cleans_temporary_file(tmp_path, monkeypatch):
    manifest_tools = runpy.run_path(str(ROOT / "desktop/generate-strategy-source-manifest.py"))
    target = tmp_path / "strategy-source-manifest.json"
    original_replace = Path.replace

    def fail_target_replace(source, destination):
        if Path(destination) == target:
            raise OSError("synthetic replace failure")
        return original_replace(source, destination)

    monkeypatch.setattr(Path, "replace", fail_target_replace)

    try:
        manifest_tools["write_manifest"](ROOT, target)
    except OSError as exc:
        assert str(exc) == "synthetic replace failure"
    else:
        raise AssertionError("write_manifest unexpectedly survived a failed atomic replace")

    assert not list(tmp_path.iterdir())


def test_local_macos_build_fails_closed_on_signing_or_verification_error():
    makefile = (ROOT / "Makefile.desktop").read_text(encoding="utf-8")
    signing_script = (ROOT / "desktop/sign-macos-app.sh").read_text(encoding="utf-8")
    verification_script = (ROOT / "desktop/verify-macos-app.sh").read_text(encoding="utf-8")
    app_smoke_script = (ROOT / "desktop/smoke-macos-app.sh").read_text(encoding="utf-8")
    backend_smoke_script = (ROOT / "desktop/smoke-macos-backend.sh").read_text(encoding="utf-8")

    assert "set -euo pipefail" in makefile
    assert "SIGNED_MACOS_APP ?= $(HOME)/Applications/Meridian.app" in makefile
    assert 'bash desktop/sign-macos-app.sh "$$APP" "$$VERIFIED_APP"' in makefile
    assert 'bash desktop/verify-macos-app.sh "$$VERIFIED_APP"' in makefile
    assert "COPYFILE_DISABLE=1 tar" in signing_script
    assert "com.apple.FinderInfo" in verification_script
    assert "com.apple.ResourceFork" in verification_script
    assert "codesign --verify --deep --strict --verbose=4" in verification_script
    for smoke_script in (app_smoke_script, backend_smoke_script):
        assert "/usr/bin/env -i" in smoke_script
        assert 'HOME="$SMOKE_HOME"' in smoke_script
        assert 'DATA_DIR="$SMOKE_DATA"' in smoke_script
        assert "/api/territories/" in smoke_script
    assert "Origin: tauri://localhost" in app_smoke_script
    assert "Sec-Fetch-Site: cross-site" in app_smoke_script
    assert '"namespaceId"' in app_smoke_script
    assert '--data-binary "@$MUTATION_BODY"' in app_smoke_script


@pytest.mark.parametrize(
    ("os_name", "architecture", "expected"),
    [
        ("Darwin", "arm64", "aarch64-apple-darwin app"),
        ("Linux", "x86_64", "x86_64-unknown-linux-gnu deb"),
    ],
)
def test_native_desktop_target_resolver_accepts_only_supported_pairs(os_name, architecture, expected):
    result = subprocess.run(
        ["bash", ROOT / "desktop/resolve-native-target.sh", os_name, architecture],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == expected


@pytest.mark.parametrize(
    ("os_name", "architecture"),
    [
        ("Darwin", "x86_64"),
        ("Linux", "aarch64"),
        ("Windows_NT", "AMD64"),
    ],
)
def test_native_desktop_target_resolver_rejects_unsupported_pairs(os_name, architecture):
    result = subprocess.run(
        ["bash", ROOT / "desktop/resolve-native-target.sh", os_name, architecture],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )

    assert result.returncode != 0
    assert "supports only macOS ARM64 and Linux x64" in result.stderr


def test_local_desktop_build_uses_the_canonical_target_and_bundle_mapping():
    makefile = (ROOT / "Makefile.desktop").read_text(encoding="utf-8")
    sidecar = (ROOT / "desktop/build-backend.sh").read_text(encoding="utf-8")
    rust = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")

    assert "desktop/resolve-native-target.sh" in makefile
    assert 'tauri build --bundles "$$bundle"' in makefile
    assert "desktop/resolve-native-target.sh" in sidecar
    assert "Darwin) os=" not in sidecar
    assert 'all(target_os = "macos", target_arch = "aarch64")' in rust
    assert 'all(target_os = "linux", target_arch = "x86_64")' in rust
    assert "supports only macOS ARM64 and Linux x64" in rust


def test_private_main_builds_publish_checksumed_native_packages():
    workflows = {
        name: (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
        for name in ("desktop-macos.yml", "desktop-linux.yml")
    }
    workflow = "\n".join(workflows.values())
    parsed = {name: yaml.safe_load(text) for name, text in workflows.items()}
    publisher = (ROOT / "tools/publish_private_release.py").read_text(encoding="utf-8")

    assert 'PYTHON_BIN=python3.12 bash desktop/smoke-macos-app.sh "$APP"' in workflow
    assert 'codesign --verify --deep --strict --verbose=4 "$APP"' in workflow
    assert 'shasum -a 256 "$(basename "$asset")"' in workflow
    assert 'sha256sum "$(basename "$asset")"' in workflow
    assert workflow.count("contents: write") == 2
    main_jobs = [
        job for definition in parsed.values() for name, job in definition["jobs"].items() if name.endswith("-main")
    ]
    assert len(main_jobs) == 2
    assert all(
        "tools/publish_private_release.py desktop/release-artifacts/*"
        in "\n".join(str(step.get("run", "")) for step in job["steps"])
        for job in main_jobs
    )
    assert 'tag = f"private-{sha[:12]}"' in publisher
    assert '"target_commitish": sha' in publisher
    assert '"prerelease": True' in publisher


def test_desktop_window_state_restores_geometry_without_fullscreen_or_early_visibility():
    cargo = (ROOT / "src-tauri/Cargo.toml").read_text(encoding="utf-8")
    lib = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")

    assert 'tauri-plugin-window-state = "2"' in cargo
    flags = "StateFlags::POSITION | StateFlags::SIZE | StateFlags::MAXIMIZED"
    assert flags in lib
    assert "StateFlags::FULLSCREEN" not in lib
    assert "StateFlags::VISIBLE" not in lib


def test_desktop_single_instance_owns_the_sidecar_lifecycle():
    cargo = (ROOT / "src-tauri/Cargo.toml").read_text(encoding="utf-8")
    lib = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")

    assert 'tauri-plugin-single-instance = "2"' in cargo
    single_instance = ".plugin(tauri_plugin_single_instance::init"
    assert single_instance in lib
    assert lib.index(single_instance) < lib.index(".plugin(tauri_plugin_shell::init())")
    assert 'app.get_webview_window("main")' in lib
    assert "window.set_focus()" in lib


def test_linux_workflow_packages_only_the_supported_x64_architecture():
    workflow = yaml.safe_load((ROOT / ".github/workflows/desktop-linux.yml").read_text(encoding="utf-8"))

    assert set(workflow["jobs"]) == {"desktop-linux-x64-app", "desktop-linux-x64-main"}
    assert workflow["jobs"]["desktop-linux-x64-app"]["runs-on"] == "ubuntu-26.04"
    package_step = next(
        step
        for step in workflow["jobs"]["desktop-linux-x64-main"]["steps"]
        if step.get("name") == "Package the smoked .deb for download"
    )
    assert "linux-x64.deb" in package_step["run"]
    assert "arm64" not in package_step["run"].lower()
    extract_step = next(
        step
        for step in workflow["jobs"]["desktop-linux-x64-app"]["steps"]
        if step.get("name") == "Assert + extract the .deb (payload sidecar; extract to a private root)"
    )
    assert 'expected_deb_arch="amd64"' in extract_step["run"]
    assert "arm64" not in extract_step["run"].lower()
    assert 'dpkg-deb --field "$DEB" Architecture' in extract_step["run"]


def test_windows_is_not_a_build_runtime_or_release_target():
    assert not (ROOT / ".github/workflows/desktop-windows.yml").exists()
    assert not (ROOT / "tools/provision-desktop-runner.ps1").exists()
    main = (ROOT / "src-tauri/src/main.rs").read_text(encoding="utf-8")
    lib = (ROOT / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    assert "windows_subsystem" not in main
    assert "supports only macOS ARM64 and Linux x64" in lib
    api_sources = [ROOT / "server/api.py"]
    api_sources += sorted((ROOT / "server/platform").rglob("*.py")) + sorted((ROOT / "server/features").rglob("*.py"))
    api = "\n".join(path.read_text(encoding="utf-8") for path in api_sources)
    publisher = (ROOT / "tools/publish_private_release.py").read_text(encoding="utf-8")
    tauri = (ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8")
    icon_scripts = "\n".join(
        (ROOT / path).read_text(encoding="utf-8")
        for path in ("desktop/generate-icons.sh", "desktop/generate-icons-placeholder.sh")
    )
    assert "import msvcrt" not in api
    assert 'platform.system() == "Windows"' not in api
    for key in ("APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "USERPROFILE", "WINDIR"):
        assert f'"{key}"' not in api
    assert 'os.name != "nt"' not in api
    assert "windows-x64.msi" not in publisher
    assert "icon.ico" not in tauri
    assert "icon.ico" not in icon_scripts
    assert "cargo tauri icon" in icon_scripts
    assert "npx tauri icon" not in icon_scripts
    assert not (ROOT / "src-tauri/icons/icon.ico").exists()


def test_macos_backend_launcher_forwards_args_and_adds_homebrew_to_the_finder_path(tmp_path: Path):
    contents = tmp_path / "Meridian.app" / "Contents"
    macos = contents / "MacOS"
    payload_dir = contents / "Resources" / "meridian-backend-bundle"
    macos.mkdir(parents=True)
    payload_dir.mkdir(parents=True)

    launcher = macos / "meridian-backend"
    launcher.write_bytes((ROOT / "desktop/macos-backend-launcher.sh").read_bytes())
    launcher.chmod(0o755)

    payload = payload_dir / "meridian-backend"
    payload.write_text('#!/bin/sh\nprintf "%s\\n" "$@" "$PATH"\n', encoding="utf-8")
    payload.chmod(0o755)

    finder_path = "/usr/bin:/bin:/usr/sbin:/sbin"
    result = subprocess.run(
        [launcher, "--host", "127.0.0.1", "--port", "43123"],
        env={"PATH": finder_path},
        check=True,
        capture_output=True,
        text=True,
    )
    assert result.stdout.splitlines() == [
        "--host",
        "127.0.0.1",
        "--port",
        "43123",
        f"{finder_path}:/opt/homebrew/bin",
    ]


def test_macos_signing_refuses_an_output_path_that_is_not_an_app_bundle(tmp_path):
    bins = tmp_path / "bin"
    bins.mkdir()
    for name, body in {"uname": "echo Darwin", "codesign": "exit 0", "xattr": "exit 0"}.items():
        (bins / name).write_text(f"#!/bin/sh\n{body}\n")
        (bins / name).chmod(0o755)
    built_app = tmp_path / "build/Meridian.app"
    (built_app / "Contents").mkdir(parents=True)
    downloads = tmp_path / "Downloads"
    downloads.mkdir()
    (downloads / "owner-file.txt").write_text("keep", encoding="utf-8")

    result = subprocess.run(
        ["bash", str(ROOT / "desktop/sign-macos-app.sh"), str(built_app), str(downloads)],
        env=os.environ | {"PATH": f"{bins}{os.pathsep}{os.environ['PATH']}", "TMPDIR": str(tmp_path)},
        capture_output=True,
        text=True,
    )

    assert result.returncode != 0
    assert (downloads / "owner-file.txt").read_text(encoding="utf-8") == "keep"
