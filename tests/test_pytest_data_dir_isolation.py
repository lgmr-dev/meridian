import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from server.platform.market_data.downloads import download_cpi
from server.platform.runtime import get_data_dir

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR_TEST = "tests/test_pytest_data_dir_isolation.py::test_writes_into_the_resolved_data_directory"


def test_writes_into_the_resolved_data_directory() -> None:
    written = Path(get_data_dir()) / "pytest-isolation-probe.txt"
    written.write_text("synthetic\n", encoding="utf-8")

    assert written.read_text(encoding="utf-8") == "synthetic\n"


@pytest.mark.parametrize("data_dir_env", ["unset", "inherited"])
def test_pytest_session_never_uses_the_resolved_data_directory(tmp_path: Path, data_dir_env: str) -> None:
    sentinel = tmp_path / "owner-data"
    sentinel.mkdir()
    home = tmp_path / "home"
    home.mkdir()
    rc_text = json.dumps({"data_dir": str(sentinel)})
    (home / ".meridian.json").write_text(rc_text, encoding="utf-8")
    inherited = tmp_path / "inherited-data"
    inherited.mkdir()

    env = {**os.environ, "HOME": str(home)}
    env.pop("DATA_DIR", None)
    if data_dir_env == "inherited":
        env["DATA_DIR"] = str(inherited)

    child = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", DATA_DIR_TEST],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )

    assert child.returncode == 0, child.stdout + child.stderr
    assert list(sentinel.iterdir()) == []
    assert list(inherited.iterdir()) == []
    assert (home / ".meridian.json").read_text(encoding="utf-8") == rc_text


def test_pytest_session_refuses_the_fred_cpi_download(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="pytest refuses the FRED CPI download"):
        download_cpi(str(tmp_path))

    assert not (tmp_path / "cache" / "inflation" / "inflation.csv").exists()
