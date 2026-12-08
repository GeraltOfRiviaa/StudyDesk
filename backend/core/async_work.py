import asyncio
from collections.abc import Coroutine
from contextlib import suppress
from typing import Any, TypeVar

from anyio import CancelScope


T = TypeVar("T")


async def finish_on_cancel(operation: Coroutine[Any, Any, T]) -> T:
    """Keep locks and input resources alive until dispatched work actually finishes."""
    task = asyncio.create_task(operation)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        # AnyIO scopes and repeated asyncio cancellations must both leave time to join the task.
        with CancelScope(shield=True):
            while not task.done():
                with suppress(asyncio.CancelledError, Exception):
                    await asyncio.shield(task)
            with suppress(asyncio.CancelledError, Exception):
                task.result()
        raise
