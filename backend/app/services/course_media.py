"""Хранилище приватных изображений курсов клана."""
from __future__ import annotations

import asyncio
import hashlib
import re
from pathlib import Path
from urllib.parse import quote

import httpx

from app.core.config import settings
from app.core.errors import AppError, NotFoundError


IMAGE_FORMATS: tuple[tuple[str, str, tuple[bytes, ...]], ...] = (
    ("image/png", "png", (b"\x89PNG\r\n\x1a\n",)),
    ("image/jpeg", "jpg", (b"\xff\xd8\xff",)),
    ("image/gif", "gif", (b"GIF87a", b"GIF89a")),
    ("image/webp", "webp", ()),
)
MEDIA_FILENAME = re.compile(r"^[0-9a-f]{32}\.(?:png|jpg|gif|webp)$", re.IGNORECASE)
MEDIA_TYPES = {extension: content_type for content_type, extension, _ in IMAGE_FORMATS}


def sniff_image(data: bytes) -> tuple[str, str] | None:
    """Определить поддерживаемый формат по сигнатуре, не доверяя имени/MIME клиента."""
    for content_type, extension, signatures in IMAGE_FORMATS:
        if signatures and any(data.startswith(signature) for signature in signatures):
            return content_type, extension
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp", "webp"
    return None


def media_content_type(filename: str) -> str | None:
    if not MEDIA_FILENAME.fullmatch(filename):
        return None
    return MEDIA_TYPES[filename.rsplit(".", 1)[1].lower()]


def _clan_prefix(clan_id: str) -> str:
    # ID клана не попадает в ключ объекта открытым текстом и не может влиять на путь.
    digest = hashlib.sha256(clan_id.encode("utf-8")).hexdigest()[:32]
    return f"clans/{digest}/courses"


def _object_key(clan_id: str, filename: str) -> str:
    return f"{_clan_prefix(clan_id)}/{filename}"


def _storage_mode() -> str:
    has_url = bool(settings.SUPABASE_URL.strip())
    has_key = bool(settings.SUPABASE_SECRET_KEY.strip())
    if has_url and has_key:
        return "supabase"
    if has_url or has_key:
        raise AppError(message_key="errors.internal", code="course_media_storage", status_code=503)
    if settings.ENV == "local":
        return "local"
    raise AppError(message_key="errors.internal", code="course_media_storage", status_code=503)


def _object_url(clan_id: str, filename: str) -> str:
    bucket = quote(settings.COURSE_MEDIA_BUCKET, safe="")
    key = quote(_object_key(clan_id, filename), safe="/")
    return f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}"


def _supabase_headers(content_type: str | None = None) -> dict[str, str]:
    secret = settings.SUPABASE_SECRET_KEY
    headers = {"Authorization": f"Bearer {secret}", "apikey": secret}
    if content_type:
        headers["Content-Type"] = content_type
        headers["x-upsert"] = "false"
    return headers


def _local_path(clan_id: str, filename: str) -> Path:
    # clan prefix and filename are generated/validated above; resolve still prevents
    # an unusual configured root from escaping the intended storage directory.
    root = Path(settings.COURSE_MEDIA_LOCAL_DIR).expanduser().resolve()
    target = (root / _clan_prefix(clan_id) / filename).resolve()
    if not target.is_relative_to(root):
        raise NotFoundError()
    return target


def _storage_error() -> AppError:
    return AppError(message_key="errors.internal", code="course_media_storage", status_code=503)


async def store_course_image(clan_id: str, filename: str, content_type: str, data: bytes) -> None:
    mode = _storage_mode()
    if mode == "local":
        target = _local_path(clan_id, filename)
        await asyncio.to_thread(target.parent.mkdir, parents=True, exist_ok=True)
        await asyncio.to_thread(target.write_bytes, data)
        return

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.post(
                _object_url(clan_id, filename),
                content=data,
                headers=_supabase_headers(content_type),
            )
    except httpx.RequestError as exc:
        raise _storage_error() from exc
    if response.status_code >= 300:
        raise _storage_error()


async def read_course_image(clan_id: str, filename: str) -> tuple[bytes, str]:
    content_type = media_content_type(filename)
    if content_type is None:
        raise NotFoundError()

    if _storage_mode() == "local":
        path = _local_path(clan_id, filename)
        try:
            data = await asyncio.to_thread(path.read_bytes)
        except FileNotFoundError as exc:
            raise NotFoundError() from exc
        return data, content_type

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.get(_object_url(clan_id, filename), headers=_supabase_headers())
    except httpx.RequestError as exc:
        raise _storage_error() from exc
    if response.status_code in (400, 404):
        raise NotFoundError()
    if response.status_code >= 300:
        raise _storage_error()
    return response.content, content_type
