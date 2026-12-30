import atexit
import os
import shutil
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pytest

_SESSION_DATA_DIR = tempfile.mkdtemp(prefix="meridian-pytest-")
atexit.register(shutil.rmtree, _SESSION_DATA_DIR, ignore_errors=True)
os.environ["DATA_DIR"] = _SESSION_DATA_DIR
_FRED_CPI_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL"
_urlopen = urllib.request.urlopen


def _urlopen_without_fred_cpi(url: Any, *args: Any, **kwargs: Any) -> Any:
    if isinstance(url, str) and url.startswith(_FRED_CPI_URL):
        raise urllib.error.URLError("pytest refuses the FRED CPI download")
    return _urlopen(url, *args, **kwargs)


def pytest_configure(config: pytest.Config) -> None:
    from server.platform import runtime

    runtime._state.data_dir = _SESSION_DATA_DIR
    runtime.MERIDIAN_RC = Path(_SESSION_DATA_DIR) / ".meridian.json"
    urllib.request.urlopen = _urlopen_without_fred_cpi
