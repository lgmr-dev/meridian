import json
import os
import sys
from collections import Counter
from pathlib import Path

import pytest

from tools import check_warnings
from tools.check_warnings import compare_warnings, extract_warnings, main


def test_extracts_current_warning_shapes() -> None:
    repo = Path("/repo").resolve()
    output = """
/repo/src/App.jsx
   1:8  warning  'React' is defined but never used  no-unused-vars
   2:8  warning  Unused eslint-disable directive (no problems were reported from 'no-console')
  /repo/server/tests/test_synthetic_warning.py:135: DeprecationWarning: A synthetic helper argument is deprecated.
  /repo/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1: StarletteDeprecationWarning: TestClient warning.
  ../../../../../../../external/meridian/.venv/lib/python3.14/site-packages/fastapi/testclient.py:1: StarletteDeprecationWarning: Reused venv warning.
(node:12345) Warning: `--localstorage-file` was provided without a valid path
Warning: validateDOMNesting(...): <tr> cannot appear as a child of <div>.
(!) Some chunks are larger than 500 kB after minification. Consider:
"""

    assert extract_warnings(output, repo) == Counter(
        {
            "eslint|src/App.jsx|1:8|no-unused-vars|'React' is defined but never used": 1,
            "eslint|src/App.jsx|2:8|<no-rule>|"
            "Unused eslint-disable directive (no problems were reported from 'no-console')": 1,
            "python|server/tests/test_synthetic_warning.py|135|DeprecationWarning|"
            "A synthetic helper argument is deprecated.": 1,
            "python|.venv/lib/python<version>/site-packages/fastapi/testclient.py|1|"
            "StarletteDeprecationWarning|TestClient warning.": 1,
            "python|.venv/lib/python<version>/site-packages/fastapi/testclient.py|1|"
            "StarletteDeprecationWarning|Reused venv warning.": 1,
            "node|Warning|`--localstorage-file` was provided without a valid path": 1,
            "generic|Warning: validateDOMNesting(...): <tr> cannot appear as a child of <div>.": 1,
            "vite|Some chunks are larger than 500 kB after minification. Consider:": 1,
        }
    )


def test_extracts_python_warnings_from_sibling_worktree_as_repo_relative(tmp_path: Path) -> None:
    repo = tmp_path / "main"
    warning_file = repo / "server/tests/test_synthetic_warning.py"
    warning_file.parent.mkdir(parents=True)
    warning_file.touch()

    sibling_file = tmp_path / "fix-budget-import-review-ux/server/tests/test_synthetic_warning.py"
    output = (
        f"{sibling_file}:135: DeprecationWarning: A synthetic helper argument is deprecated; "
        "pass an owner-share float such as 1.0 or 0.5, or a date-sliced schedule.\n"
    )

    assert extract_warnings(output, repo) == Counter(
        {
            "python|server/tests/test_synthetic_warning.py|135|DeprecationWarning|"
            "A synthetic helper argument is deprecated; pass an owner-share float such as 1.0 or 0.5, "
            "or a date-sliced schedule.": 1
        }
    )


def test_compare_flags_resolved_baseline_entries_for_tightening() -> None:
    observed = Counter({"known": 2, "known-wildcard": 20, "new": 1})
    allowed = {"known": 1, "known-wildcard": "*", "resolved": 3}

    unexpected, resolved = compare_warnings(observed, allowed)

    assert unexpected == [("known", 2, 1), ("new", 1, 0)]
    assert resolved == [("resolved", 0, 3)]


class _FdStdout:
    encoding = "utf-8"

    def __init__(self, fd: int) -> None:
        self._fd = fd

    def fileno(self) -> int:
        return self._fd


def test_emit_silences_after_reader_closes(monkeypatch) -> None:
    read_fd, write_fd = os.pipe()
    os.close(read_fd)
    try:
        monkeypatch.setattr(sys, "stdout", _FdStdout(write_fd))
        monkeypatch.setattr(check_warnings, "_stdout_dead", False)
        check_warnings._emit("x")
        assert check_warnings._stdout_dead is True
        check_warnings._emit("y")
    finally:
        os.close(write_fd)


def test_emit_retries_on_eagain_without_losing_data(monkeypatch) -> None:
    fcntl = pytest.importorskip("fcntl")
    import threading

    read_fd, write_fd = os.pipe()
    try:
        flags = fcntl.fcntl(write_fd, fcntl.F_GETFL)
        fcntl.fcntl(write_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

        monkeypatch.setattr(sys, "stdout", _FdStdout(write_fd))
        monkeypatch.setattr(check_warnings, "_stdout_dead", False)

        payload = "y" * (1 << 20)
        received = bytearray()

        def drain() -> None:
            while len(received) < len(payload):
                chunk = os.read(read_fd, 65536)
                if not chunk:
                    break
                received.extend(chunk)

        reader = threading.Thread(target=drain)
        reader.start()
        check_warnings._emit(payload)
        reader.join(timeout=10)

        assert received.decode() == payload
    finally:
        os.close(read_fd)
        os.close(write_fd)


def test_emit_falls_back_when_stdout_has_no_fd(monkeypatch) -> None:
    written: list[str] = []

    class _NoFd:
        def fileno(self) -> int:
            raise OSError("captured stream has no fd")

        def write(self, text: str) -> int:
            written.append(text)
            return len(text)

    monkeypatch.setattr(sys, "stdout", _NoFd())
    monkeypatch.setattr(check_warnings, "_stdout_dead", False)
    check_warnings._emit("z")
    assert written == ["z"]


def test_exit_with_verdict_uses_code_and_tolerates_flush_error(monkeypatch) -> None:
    class _Stdout:
        def flush(self) -> None:
            raise BrokenPipeError

    monkeypatch.setattr(sys, "stdout", _Stdout())
    with pytest.raises(SystemExit) as exc:
        check_warnings._exit_with_verdict(0)
    assert exc.value.code == 0


def test_main_fails_when_baseline_entry_disappears(tmp_path: Path, capsys) -> None:
    baseline = tmp_path / "warning-baseline.json"
    baseline.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "surfaces": {
                    "unit": {
                        "command": "unit",
                        "allowed": {"generic|Warning: reviewed warning": 1},
                    }
                },
            }
        ),
        encoding="utf-8",
    )

    rc = main(
        [
            "--baseline",
            str(baseline),
            "--surface",
            "unit",
            "--",
            sys.executable,
            "-c",
            "print('clean output')",
        ]
    )

    assert rc == 1
    assert "baseline fingerprint(s) were not observed" in capsys.readouterr().err
