from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _write_executable(path: Path, content: str) -> None:
    path.write_text(content, encoding="utf-8")
    path.chmod(0o755)


def test_install_locked_reinstalls_when_lockfile_stamp_changes(tmp_path):
    (tmp_path / ".venv/bin").mkdir(parents=True)
    (tmp_path / "node_modules/.bin").mkdir(parents=True)
    (tmp_path / "bin").mkdir()
    (tmp_path / "requirements-dev.lock").write_text("python-lock-v1\n", encoding="utf-8")
    (tmp_path / "package-lock.json").write_text('{"lockfileVersion": 3}\n', encoding="utf-8")

    _write_executable(tmp_path / ".venv/bin/python", "#!/bin/sh\nexit 0\n")
    _write_executable(
        tmp_path / ".venv/bin/pip",
        "#!/bin/sh\nprintf 'pip %s\\n' \"$*\" >> install.log\nexit 0\n",
    )
    _write_executable(
        tmp_path / "bin/npm",
        "#!/bin/sh\nprintf 'npm %s\\n' \"$*\" >> install.log\nexit 0\n",
    )

    env = {"PATH": f"{tmp_path / 'bin'}:/usr/bin:/bin:/sbin:/usr/sbin"}
    make_cmd = ["make", "-f", str(ROOT / "Makefile"), "install-locked", "VENV=.venv/bin"]

    first = subprocess.run(make_cmd, cwd=tmp_path, env=env, text=True, capture_output=True, check=False)
    assert first.returncode == 0, first.stderr
    first_log = (tmp_path / "install.log").read_text(encoding="utf-8")
    first_stamp = (tmp_path / ".venv/.locked-stamp").read_text(encoding="utf-8")
    assert "pip install --require-hashes -r requirements-dev.lock" in first_log
    assert "npm ci" in first_log

    second = subprocess.run(make_cmd, cwd=tmp_path, env=env, text=True, capture_output=True, check=False)
    assert second.returncode == 0, second.stderr
    assert (tmp_path / "install.log").read_text(encoding="utf-8") == first_log
    assert "[install-locked] locked deps present, skipping" in second.stdout

    (tmp_path / "requirements-dev.lock").write_text("python-lock-v2\n", encoding="utf-8")

    third = subprocess.run(make_cmd, cwd=tmp_path, env=env, text=True, capture_output=True, check=False)
    assert third.returncode == 0, third.stderr
    updated_log = (tmp_path / "install.log").read_text(encoding="utf-8")
    updated_stamp = (tmp_path / ".venv/.locked-stamp").read_text(encoding="utf-8")
    assert updated_log.count("pip install --require-hashes -r requirements-dev.lock") == 2
    assert updated_log.count("npm ci") == 2
    assert updated_stamp != first_stamp
