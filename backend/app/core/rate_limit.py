from __future__ import annotations

import asyncio
import hashlib
import hmac
import ipaddress
import logging
import time
from datetime import UTC, datetime

from fastapi import Request
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert

from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.core.errors import AppError
from app.models.rate_limit import ApiRateLimitBucket

log = logging.getLogger(__name__)
_cleanup_lock = asyncio.Lock()
_last_cleanup_at = 0.0
_CLEANUP_INTERVAL_SEC = 300


def _client_ip(request: Request) -> str:
    peer = request.client.host if request.client else "unknown"
    trusted_proxies = {part.strip() for part in settings.TRUSTED_PROXY_IPS.split(",") if part.strip()}
    forwarded = request.headers.get("x-chronum-client-ip")
    candidate = forwarded if peer in trusted_proxies and forwarded else peer
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return "unknown"


def _bucket_id(
    scope: str,
    request: Request,
    identity: str,
    window_start: int,
    *,
    include_ip: bool = True,
) -> str:
    ip_part = _client_ip(request) if include_ip else ""
    material = f"{settings.ENV}\0{scope}\0{ip_part}\0{identity}\0{window_start}".encode()
    return hmac.new(settings.JWT_SECRET.encode(), material, hashlib.sha256).hexdigest()


async def enforce_rate_limit(
    request: Request,
    *,
    scope: str,
    limit: int,
    window_seconds: int,
    identity: str = "anonymous",
    include_ip: bool = True,
) -> None:
    """Atomically count a fixed-window bucket in PostgreSQL so all replicas share limits."""
    global _last_cleanup_at
    now_epoch = int(time.time())
    window_start = now_epoch - now_epoch % window_seconds
    window_end = window_start + window_seconds
    now = datetime.now(UTC)
    bucket_id = _bucket_id(scope, request, identity, window_start, include_ip=include_ip)
    expires_at = datetime.fromtimestamp(window_end + window_seconds, UTC)

    statement = insert(ApiRateLimitBucket).values(
        bucket_id=bucket_id,
        hits=1,
        expires_at=expires_at,
    )
    statement = statement.on_conflict_do_update(
        index_elements=[ApiRateLimitBucket.bucket_id],
        set_={"hits": ApiRateLimitBucket.hits + 1},
    ).returning(ApiRateLimitBucket.hits)

    async with AsyncSessionLocal() as session:
        hits = (await session.execute(statement)).scalar_one()
        async with _cleanup_lock:
            monotonic_now = time.monotonic()
            if monotonic_now - _last_cleanup_at >= _CLEANUP_INTERVAL_SEC:
                _last_cleanup_at = monotonic_now
                await session.execute(delete(ApiRateLimitBucket).where(ApiRateLimitBucket.expires_at <= now))
        await session.commit()

    if hits > limit:
        retry_after = max(1, window_end - now_epoch)
        log.warning("rate_limit.exceeded scope=%s retry_after=%s", scope, retry_after)
        raise AppError(
            status_code=429,
            code="rate_limited",
            message_key="errors.rate_limited",
            params={"seconds": retry_after},
            headers={"Retry-After": str(retry_after)},
        )
