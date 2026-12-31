import logging
import os
import time
from collections.abc import Callable

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from server.platform import runtime

logger = logging.getLogger(__name__)

router = APIRouter()


def _touch_numpy() -> None:
    import numpy as np

    if float(np.array([1.0]).sum()) != 1.0:
        raise RuntimeError("numpy smoke check returned an unexpected result")


def _touch_scipy_optimize() -> None:
    import scipy.optimize as scipy_optimize

    if scipy_optimize.minimize is None:
        raise RuntimeError("scipy.optimize.minimize is unavailable")


def _touch_scipy_cluster_hierarchy() -> None:
    import scipy.cluster.hierarchy as scipy_hierarchy

    if scipy_hierarchy.linkage is None:
        raise RuntimeError("scipy.cluster.hierarchy.linkage is unavailable")


def _touch_pandas() -> None:
    import pandas as pd

    if pd.DataFrame({"a": [1]}).shape != (1, 1):
        raise RuntimeError("pandas smoke check returned an unexpected shape")


def _touch_openpyxl() -> None:
    import openpyxl

    if openpyxl.Workbook().active is None:
        raise RuntimeError("openpyxl smoke check could not create a workbook")


def _touch_yfinance() -> None:
    import yfinance

    if yfinance.__name__ != "yfinance":
        raise RuntimeError("yfinance smoke check imported an unexpected module")


def _touch_bs4() -> None:
    from bs4 import BeautifulSoup

    if BeautifulSoup("<a/>", "html.parser").find("a") is None:
        raise RuntimeError("bs4 smoke check could not parse HTML")


_DEEP_HEALTH_CHECKS: tuple[tuple[str, Callable[[], None]], ...] = (
    ("numpy", _touch_numpy),
    ("scipy.optimize", _touch_scipy_optimize),
    ("scipy.cluster.hierarchy", _touch_scipy_cluster_hierarchy),
    ("pandas", _touch_pandas),
    ("openpyxl", _touch_openpyxl),
    ("yfinance", _touch_yfinance),
    ("bs4", _touch_bs4),
)


@router.get("/")
def root():
    return {"status": "ok"}


@router.get("/health")
def health():
    return {"status": "healthy", "timestamp": time.time()}


@router.get("/health/deep")
def deep_health() -> JSONResponse:
    verified = []
    for module_name, check in _DEEP_HEALTH_CHECKS:
        try:
            check()
        except Exception as exc:
            logger.exception("Deep health check failed for %s", module_name)
            return JSONResponse(
                status_code=503,
                content={
                    "status": "unhealthy",
                    "module": module_name,
                    "error": type(exc).__name__,
                    "verified": verified,
                },
            )
        verified.append(module_name)
    return JSONResponse(content={"status": "healthy", "modules": verified})


@router.get("/api/tickers")
def list_tickers():
    if not os.path.isdir(runtime.get_data_dir()):
        return {"tickers": [], "has_inflation": False}
    files = os.listdir(runtime.get_data_dir())
    tickers = sorted(
        [f.replace(".csv", "") for f in files if f.endswith(".csv") and f.lower() not in ("inflation.csv", "cpi.csv")]
    )
    has_inflation = any(f.lower() in ("inflation.csv", "cpi.csv") for f in files)
    return {"tickers": tickers, "has_inflation": has_inflation}
