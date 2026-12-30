import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BOUNDARY = r"""
import json, os, pathlib, sys, time
name = pathlib.Path(sys.argv[0]).name
root = pathlib.Path(os.environ["FIXTURE_ROOT"])
args = sys.argv[1:]
if name == "uname":
    print(os.environ["FIXTURE_PLATFORM"])
elif name == "jq":
    try:
        value = json.loads(pathlib.Path(args[-1]).read_text() if len(args) > 2 else sys.stdin.read())
        print(value["data_dir"] if "data_dir" in args[1] else value["path"])
    except (OSError, ValueError, KeyError):
        sys.exit(1)
elif name == "curl":
    if args[-1].endswith("/health"):
        print('{"status":"healthy"}')
    elif args[-1].endswith("/api/config/data-dir"):
        print(json.dumps({"path": os.environ["FIXTURE_RESOLVED_DATA"]}))
    else:
        sys.exit(90)
elif name == "uvicorn":
    (root / "api-pid").write_text(str(os.getpid()))
    while True:
        time.sleep(1)
elif name in ("docker", "podman"):
    reachable = os.environ.get(f"FIXTURE_{name.upper()}_REACHABLE", "1") == "1"
    if args[:1] == ["--url"]:
        reachable = args[1] == os.environ.get("FIXTURE_PODMAN_SOCKET")
        args = args[2:]
    if args == ["info"]:
        sys.exit(0 if reachable else 1)
    if args == ["info", "--format", "{{.Host.Security.Rootless}}"]:
        print(os.environ.get("FIXTURE_PODMAN_ROOTLESS", "true"))
        sys.exit(0 if reachable else 125)
    if args == ["--version"]:
        print(os.environ.get("FIXTURE_DOCKER_VERSION", f"{name} version 0.0.0"))
        sys.exit(0)
    if args == ["version", "--format", "{{range .Server.Components}}{{.Name}} {{end}}"]:
        print(os.environ.get("FIXTURE_DOCKER_SERVER", "Engine containerd "))
        sys.exit(0 if reachable else 1)
    if args == ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]:
        print(os.environ.get("FIXTURE_DOCKER_CONTEXT_HOST", "unix:///var/run/docker.sock"))
        sys.exit(0)
    if args == ["compose", "version"] and name == "docker" and os.environ.get("FIXTURE_DOCKER_COMPOSE_MISSING"):
        sys.exit(1)
    if args == ["compose", "version"]:
        print(os.environ.get("FIXTURE_COMPOSE_PROVIDER", "Docker Compose version v2.40.3"))
        sys.exit(int(os.environ.get("FIXTURE_COMPOSE_VERSION_EXIT", "0")))
    if args == ["compose", "ls"]:
        sys.exit(int(os.environ.get("FIXTURE_COMPOSE_LS_EXIT", "0")))
    # Give the synthetic host process time to initialize before cleanup.
    for _ in range(100):
        if "config" in args or (root / "api-pid").exists() or os.environ.get("MERIDIAN_OWNER_MODE") != "1":
            break
        time.sleep(.01)
    (root / "engine.json").write_text(
        json.dumps({"engine": name, "host_uid": os.environ.get("HOST_UID"), "docker_host": os.environ.get("DOCKER_HOST")})
    )
    (root / "docker-args.json").write_text(json.dumps(args))
    (root / "docker-data-dir.json").write_text(json.dumps(os.environ.get("DATA_DIR")))
    if "config" in args:
        print(os.environ["FIXTURE_COMPOSE_JSON"] if "--format" in args else os.environ["FIXTURE_COMPOSE_CONFIG"])
        if "DATA_DIR" in os.environ:
            print("      DATA_DIR: " + os.environ["DATA_DIR"])
elif name == "lsof":
    sys.exit(1)
else:
    sys.exit(91)
"""


@pytest.fixture
def startup(tmp_path):
    (tmp_path / "tools").mkdir()
    (tmp_path / ".venv/bin").mkdir(parents=True)
    bins = tmp_path / "bin"
    bins.mkdir()
    shutil.copy(ROOT / "tools/dev-container.sh", tmp_path / "tools/dev-container.sh")
    shutil.copy(ROOT / "tools/doctor-container.sh", tmp_path / "tools/doctor-container.sh")
    shutil.copy(ROOT / "tools/container-engine.sh", tmp_path / "tools/container-engine.sh")
    for name in ("uname", "jq", "curl", "docker", "podman", "uvicorn", "lsof"):
        target = (tmp_path / ".venv/bin" if name == "uvicorn" else bins) / name
        target.write_text(f"#!{sys.executable}\n" + BOUNDARY)
        target.chmod(0o755)
    (tmp_path / ".venv/bin/python").symlink_to(sys.executable)

    def invoke(
        *,
        platform="Linux",
        owner=True,
        explicit_data=False,
        mismatch=False,
        doctor=False,
        config=None,
        leak=None,
        engine_env=None,
    ):
        data = str(tmp_path / ("Users" if platform == "Darwin" else "home") / "fictional-data")
        Path(data).mkdir(parents=True)
        (tmp_path / ".meridian.json").write_text(json.dumps({"data_dir": data}))
        service = {"environment": {"VITE_E2E_COMPOSE": "0"}, "volumes": []}
        if leak == "environment":
            service["environment"]["PRIVATE_PATH"] = data + "/child"
        elif leak == "mount":
            service["volumes"] = [{"source": data, "target": "/unexpected"}]
        env = dict(os.environ, HOME=str(tmp_path), PATH=f"{bins}:{os.environ['PATH']}")
        env.pop("DATA_DIR", None)
        env.update(
            FIXTURE_ROOT=str(tmp_path),
            FIXTURE_PLATFORM=platform,
            FIXTURE_RESOLVED_DATA=data + ("-different" if mismatch else ""),
            MERIDIAN_OWNER_MODE="1" if owner else "",
            FIXTURE_COMPOSE_CONFIG=config or "",
            FIXTURE_COMPOSE_JSON=json.dumps({"services": {"meridian": service}}),
            HOST_UID="1000",
        )
        env.pop("CONTAINER_ENGINE", None)
        env.pop("DOCKER_HOST", None)
        env.update(engine_env or {})
        if explicit_data:
            (tmp_path / ".meridian.json").unlink()
            env["DATA_DIR"] = data
        script = "doctor-container.sh" if doctor else "dev-container.sh"
        result = subprocess.run(
            ["bash", str(tmp_path / "tools" / script)],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        calls = tmp_path / "docker-args.json"
        docker_data = tmp_path / "docker-data-dir.json"
        invoke.docker_data = json.loads(docker_data.read_text()) if docker_data.exists() else None
        engine = tmp_path / "engine.json"
        invoke.engine = json.loads(engine.read_text()) if engine.exists() else None
        return result, json.loads(calls.read_text()) if calls.exists() else None

    invoke.root = tmp_path
    yield invoke
    pid = tmp_path / "api-pid"
    if pid.exists():
        with pytest.raises(ProcessLookupError):
            os.kill(int(pid.read_text()), 0)


def test_linux_owner_selects_loopback_network_overlay(startup):
    result, args = startup()
    assert result.returncode == 0, result.stderr
    assert args == [
        "compose",
        "-f",
        "compose.yaml",
        "-f",
        "compose.owner.yaml",
        "-f",
        "compose.owner.linux.yaml",
        "up",
        "meridian",
    ]


def test_macos_owner_preserves_docker_desktop_routing(startup):
    result, args = startup(platform="Darwin")
    assert result.returncode == 0, result.stderr
    assert args == [
        "compose",
        "-f",
        "compose.yaml",
        "-f",
        "compose.owner.yaml",
        "up",
        "meridian",
    ]


def test_owner_honors_explicit_host_api_data_directory(startup):
    result, args = startup(explicit_data=True)
    assert result.returncode == 0, result.stderr
    assert args[-2:] == ["up", "meridian"]
    assert startup.docker_data is None


def test_owner_refuses_api_using_different_data(startup):
    result, args = startup(mismatch=True)
    assert result.returncode != 0
    assert "did not resolve" in result.stderr
    assert args is None


def test_contributor_starts_without_owner_overlays_or_api(startup):
    result, args = startup(owner=False)
    assert result.returncode == 0, result.stderr
    assert args == ["compose", "up", "meridian"]


PODMAN_SHIM = "podman version 5.7.0"
PODMAN_SOCKET = "unix:///synthetic/podman.sock"
PODMAN_SERVER = {"DOCKER_HOST": PODMAN_SOCKET, "FIXTURE_PODMAN_SOCKET": PODMAN_SOCKET}


@pytest.mark.parametrize(
    "engine_env,expected",
    [
        ({}, ("docker", "1000", None)),
        ({"FIXTURE_DOCKER_REACHABLE": "0"}, ("podman", "0", None)),
        ({"CONTAINER_ENGINE": "podman"}, ("podman", "0", None)),
        ({"CONTAINER_ENGINE": "podman", "FIXTURE_PODMAN_ROOTLESS": "false"}, ("podman", "1000", None)),
        ({"FIXTURE_DOCKER_VERSION": PODMAN_SHIM}, ("podman", "0", None)),
        ({"CONTAINER_ENGINE": "docker", "FIXTURE_DOCKER_VERSION": PODMAN_SHIM}, ("podman", "0", None)),
        ({**PODMAN_SERVER, "FIXTURE_DOCKER_SERVER": "Podman Engine Conmon "}, ("podman", "0", PODMAN_SOCKET)),
        (
            {**PODMAN_SERVER, "FIXTURE_DOCKER_REACHABLE": "0", "FIXTURE_PODMAN_REACHABLE": "0"},
            ("podman", "0", PODMAN_SOCKET),
        ),
        (
            {
                "FIXTURE_DOCKER_SERVER": "Podman Engine Conmon ",
                "FIXTURE_DOCKER_CONTEXT_HOST": PODMAN_SOCKET,
                "FIXTURE_PODMAN_SOCKET": PODMAN_SOCKET,
                "FIXTURE_PODMAN_REACHABLE": "0",
            },
            ("podman", "0", PODMAN_SOCKET),
        ),
        ({"FIXTURE_COMPOSE_PROVIDER": "Docker Compose version v2.20.0"}, ("docker", "1000", None)),
        (
            {
                "FIXTURE_DOCKER_SERVER": "Podman Engine Conmon ",
                "FIXTURE_DOCKER_CONTEXT_HOST": PODMAN_SOCKET,
                "FIXTURE_PODMAN_SOCKET": PODMAN_SOCKET,
                "FIXTURE_PODMAN_REACHABLE": "0",
                "FIXTURE_DOCKER_COMPOSE_MISSING": "1",
            },
            ("podman", "0", PODMAN_SOCKET),
        ),
    ],
)
def test_contributor_selects_container_engine(startup, engine_env, expected):
    result, args = startup(owner=False, engine_env=engine_env)
    assert result.returncode == 0, result.stderr
    assert args == ["compose", "up", "meridian"]
    assert (startup.engine["engine"], startup.engine["host_uid"], startup.engine["docker_host"]) == expected


@pytest.mark.parametrize(
    "engine_env,error",
    [
        ({"FIXTURE_COMPOSE_PROVIDER": "podman-compose version 1.5.0"}, "has no Docker Compose v2 provider"),
        ({"DOCKER_HOST": "unix:///var/run/docker.sock"}, "not reachable at unix:///var/run/docker.sock"),
        ({"FIXTURE_COMPOSE_PROVIDER": "Docker Compose version v2.20.0"}, "install 2.24.4 or later"),
        ({"FIXTURE_COMPOSE_LS_EXIT": "1"}, "systemctl --user enable --now podman.socket"),
    ],
)
def test_owner_podman_refuses_unusable_engine_before_host_api(startup, engine_env, error):
    result, args = startup(engine_env={"CONTAINER_ENGINE": "podman", **engine_env})
    assert result.returncode != 0
    assert error in result.stderr
    assert args is None
    assert not (startup.root / "api-pid").exists()


@pytest.mark.parametrize(
    "platform,network,bind,error",
    [
        ("Linux", "host", "127.0.0.1", None),
        ("Linux", "host", "0.0.0.0", "UI must bind only loopback"),
        ("Linux", "bridge", "127.0.0.1", "must share host loopback"),
        ("Darwin", "bridge", "0.0.0.0", None),
    ],
)
def test_owner_doctor_validates_platform_routing_without_private_environment(startup, platform, network, bind, error):
    proxy = "127.0.0.1" if platform == "Linux" else "host.docker.internal"
    config = (
        f"    network_mode: {network}\n"
        '      MERIDIAN_SKIP_DATA_DIR: "1"\n'
        '      VITE_E2E_COMPOSE: "0"\n'
        f"      VITE_HOST: {bind}\n"
        f"      VITE_API_PROXY_TARGET: http://{proxy}:8000\n"
    )
    result, args = startup(platform=platform, explicit_data=True, doctor=True, config=config)
    if error:
        assert result.returncode != 0
        assert error in result.stderr
    else:
        assert result.returncode == 0, result.stderr
        assert "checks passed" in result.stdout
    assert ("compose.owner.linux.yaml" in args) == (platform == "Linux")
    assert startup.docker_data is None


@pytest.mark.parametrize("leak", ["environment", "mount"])
def test_linux_owner_doctor_rejects_private_paths_without_mac_fragments(startup, leak):
    config = (
        '      MERIDIAN_SKIP_DATA_DIR: "1"\n'
        '      VITE_E2E_COMPOSE: "0"\n'
        "    network_mode: host\n"
        "      VITE_HOST: 127.0.0.1\n"
        "      VITE_API_PROXY_TARGET: http://127.0.0.1:8000\n"
    )
    result, _ = startup(explicit_data=True, doctor=True, config=config, leak=leak)
    assert result.returncode != 0
    assert "must exclude the owner data path" in result.stderr
    assert "fictional-data" not in result.stderr


def test_owner_doctor_rejects_browser_test_origin_rewriting(startup):
    config = (
        '      MERIDIAN_SKIP_DATA_DIR: "1"\n'
        '      VITE_E2E_COMPOSE: "1"\n'
        "    network_mode: host\n"
        "      VITE_HOST: 127.0.0.1\n"
        "      VITE_API_PROXY_TARGET: http://127.0.0.1:8000\n"
    )
    result, _ = startup(explicit_data=True, doctor=True, config=config)
    assert result.returncode != 0
    assert "must disable browser-test origin rewriting" in result.stderr


def test_auto_detection_names_the_missing_docker_compose_plugin(startup):
    result, args = startup(
        owner=False, engine_env={"FIXTURE_DOCKER_COMPOSE_MISSING": "1", "FIXTURE_PODMAN_REACHABLE": "0"}
    )
    assert result.returncode != 0
    assert "no Docker Compose v2 plugin" in result.stderr
    assert args is None


def test_owner_podman_accepts_the_minimum_compose_version(startup):
    result, args = startup(
        engine_env={"CONTAINER_ENGINE": "podman", "FIXTURE_COMPOSE_PROVIDER": "Docker Compose version v2.24.4"}
    )
    assert result.returncode == 0, result.stderr
    assert args[-2:] == ["up", "meridian"]
