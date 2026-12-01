"""Картинки в курсах клана: проверяем реальный API-роут с локальным тестовым хранилищем."""
from __future__ import annotations

import asyncio
import re

import respx
from httpx import ASGITransport, AsyncClient, Response

from app.api.deps import get_principal
from app.core.config import settings
from app.core.permissions import ClanRole, scopes_for
from app.core.security import Principal
from app.main import app


API = "/api/v1/clan/courses"
PNG_1X1 = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000b49444154789c636000020000050001a5a27e9a0000000049454e44ae426082"
)


def _patch_setting(monkeypatch, name: str, value) -> None:
    if name in settings.model_fields:
        monkeypatch.setattr(settings, name, value)
    else:
        monkeypatch.setitem(settings.__dict__, name, value)


def _principal(clan_id: str, role: ClanRole) -> Principal:
    return Principal(user_id="media-test", clan_id=clan_id, role=role, scopes=scopes_for(role))


def test_course_image_upload_is_readable_only_inside_its_clan(tmp_path, monkeypatch):
    _patch_setting(monkeypatch, "COURSE_MEDIA_LOCAL_DIR", str(tmp_path))
    _patch_setting(monkeypatch, "COURSE_MEDIA_MAX_BYTES", 1024)
    _patch_setting(monkeypatch, "SUPABASE_URL", "")
    _patch_setting(monkeypatch, "SUPABASE_SECRET_KEY", "")
    transport = ASGITransport(app=app)

    async def main() -> None:
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            monkeypatch.setitem(app.dependency_overrides, get_principal, lambda: _principal("CLAN_A", ClanRole.OWNER))
            uploaded = await c.post(
                f"{API}/media",
                files={"file": ("tactics.png", PNG_1X1, "image/png")},
            )
            assert uploaded.status_code == 201, uploaded.text
            media = uploaded.json()
            assert media["url"].startswith(f"{API}/media/")
            assert media["content_type"] == "image/png"
            assert media["size"] == len(PNG_1X1)

            monkeypatch.setitem(app.dependency_overrides, get_principal, lambda: _principal("CLAN_A", ClanRole.MEMBER))
            same_clan = await c.get(media["url"])
            assert same_clan.status_code == 200
            assert same_clan.content == PNG_1X1
            assert same_clan.headers["content-type"] == "image/png"
            assert same_clan.headers["x-content-type-options"] == "nosniff"

            monkeypatch.setitem(app.dependency_overrides, get_principal, lambda: _principal("CLAN_B", ClanRole.OWNER))
            other_clan = await c.get(media["url"])
            assert other_clan.status_code == 404

    try:
        asyncio.run(main())
    finally:
        app.dependency_overrides.pop(get_principal, None)


def test_course_image_upload_rejects_invalid_type_oversize_and_missing_scope(tmp_path, monkeypatch):
    _patch_setting(monkeypatch, "COURSE_MEDIA_LOCAL_DIR", str(tmp_path))
    _patch_setting(monkeypatch, "COURSE_MEDIA_MAX_BYTES", 128)
    _patch_setting(monkeypatch, "SUPABASE_URL", "")
    _patch_setting(monkeypatch, "SUPABASE_SECRET_KEY", "")
    transport = ASGITransport(app=app)

    async def main() -> None:
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            monkeypatch.setitem(app.dependency_overrides, get_principal, lambda: _principal("CLAN_A", ClanRole.OWNER))
            invalid = await c.post(
                f"{API}/media",
                files={"file": ("fake.png", b"not an image", "image/png")},
            )
            assert invalid.status_code == 415

            too_large = await c.post(
                f"{API}/media",
                files={"file": ("large.png", PNG_1X1 + b"x" * 80, "image/png")},
            )
            assert too_large.status_code == 413

            monkeypatch.setitem(app.dependency_overrides, get_principal, lambda: _principal("CLAN_A", ClanRole.MEMBER))
            denied = await c.post(
                f"{API}/media",
                files={"file": ("tactics.png", PNG_1X1, "image/png")},
            )
            assert denied.status_code == 403

    try:
        asyncio.run(main())
    finally:
        app.dependency_overrides.pop(get_principal, None)


def test_course_image_upload_uses_private_supabase_storage_without_exposing_credentials(monkeypatch):
    monkeypatch.setattr(settings, "ENV", "prod")
    monkeypatch.setattr(settings, "SUPABASE_URL", "https://storage.example")
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "server-only-test-key")
    monkeypatch.setattr(settings, "COURSE_MEDIA_BUCKET", "clan-course-media")
    transport = ASGITransport(app=app)
    object_url = re.compile(
        r"^https://storage\.example/storage/v1/object/clan-course-media/"
        r"clans/[0-9a-f]{32}/courses/[0-9a-f]{32}\.png$"
    )

    async def main() -> None:
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            monkeypatch.setitem(app.dependency_overrides, get_principal, lambda: _principal("CLAN_A", ClanRole.OWNER))
            with respx.mock(assert_all_called=True) as storage:
                put = storage.post(url__regex=object_url).respond(200, json={"Key": "stored"})
                get = storage.get(url__regex=object_url).respond(200, content=PNG_1X1)
                uploaded = await c.post(
                    f"{API}/media",
                    files={"file": ("tactics.png", PNG_1X1, "image/png")},
                )
                assert uploaded.status_code == 201, uploaded.text
                media = uploaded.json()
                assert media["url"].startswith(f"{API}/media/")
                assert "server-only-test-key" not in uploaded.text
                assert put.calls.last.request.headers["apikey"] == "server-only-test-key"

                downloaded = await c.get(media["url"])
                assert downloaded.status_code == 200
                assert downloaded.content == PNG_1X1
                assert get.calls.last.request.headers["apikey"] == "server-only-test-key"

    try:
        asyncio.run(main())
    finally:
        app.dependency_overrides.pop(get_principal, None)
