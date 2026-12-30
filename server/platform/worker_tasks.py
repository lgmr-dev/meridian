import asyncio
import logging
import threading
from collections.abc import Callable
from typing import Any

from fastapi import Request

logger = logging.getLogger(__name__)


async def _await_cooperative_worker(
    request: Request,
    runner: Callable[..., Any],
    abandoned_error: type[Exception],
    label: str,
    *args: Any,
) -> Any:
    cancelled = threading.Event()
    worker = asyncio.create_task(asyncio.to_thread(runner, *args, cancelled))
    try:
        while not worker.done():
            if await request.is_disconnected():
                raise asyncio.CancelledError
            await asyncio.sleep(0.05)
        return worker.result()
    except asyncio.CancelledError:
        cancelled.set()
        try:
            await asyncio.shield(worker)
        except abandoned_error:
            pass
        except Exception:
            logger.exception("Abandoned %s worker failed during cancellation", label)
        raise
    finally:
        cancelled.set()


async def _await_cancellable_worker(
    runner: Callable[..., Any],
    abandoned_error: type[Exception],
    label: str,
    cancelled: threading.Event,
    *args: Any,
) -> Any:
    worker = asyncio.create_task(asyncio.to_thread(runner, *args, cancelled))
    try:
        return await asyncio.shield(worker)
    except asyncio.CancelledError:
        cancelled.set()
        try:
            await asyncio.shield(worker)
        except abandoned_error:
            pass
        except Exception:
            logger.exception("Abandoned %s worker failed during cancellation", label)
        raise
