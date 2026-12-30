import logging

from fastapi import HTTPException

logger = logging.getLogger(__name__)


def _raise_internal_error(label: str) -> None:
    logger.exception("%s failed", label)
    raise HTTPException(status_code=500, detail=f"{label} failed. See server logs for details.")


def _safe_exception_text(exc: Exception, *, max_len: int = 240) -> str:
    detail = str(exc).replace("\n", " ").replace("\r", " ").strip()
    if len(detail) > max_len:
        detail = detail[: max_len - 1] + "…"
    return f"{type(exc).__name__}: {detail}" if detail else type(exc).__name__
