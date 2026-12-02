from __future__ import annotations

import hashlib
import logging
from collections.abc import Awaitable, Callable

from sqlalchemy import text

from app.core.db import engine

log = logging.getLogger(__name__)


def _lock_parts(name: str) -> tuple[int, int]:
    digest = hashlib.sha256(name.encode("utf-8")).digest()
    return (
        int.from_bytes(digest[:4], byteorder="big", signed=True),
        int.from_bytes(digest[4:8], byteorder="big", signed=True),
    )


async def run_singleton_pass(name: str, action: Callable[[], Awaitable[None]]) -> bool:
    """Run one bounded scheduler pass on one replica, coordinated through PostgreSQL."""
    key1, key2 = _lock_parts(name)
    async with engine.connect() as connection:
        async with connection.begin():
            acquired = bool((await connection.execute(
                text("SELECT pg_try_advisory_xact_lock(:key1, :key2)"),
                {"key1": key1, "key2": key2},
            )).scalar_one())
            if not acquired:
                log.debug("scheduler.pass.skipped job=%s reason=another_replica_active", name)
                return False
            await action()
    return True
