from __future__ import annotations

import asyncio

import httpx

from app.core.config import settings
from app.core.limits import MAX_IMAGE_BYTES, MIB, MULTIPART_OVERHEAD_BYTES
from app.core.request_limits import RequestBodyLimitMiddleware
from app.main import app


def test_body_limits_cover_course_uploads_and_general_writes() -> None:
    prefix = settings.API_V1_PREFIX
    assert RequestBodyLimitMiddleware.limit_for("POST", f"{prefix}/clan/courses/media") == (
        MAX_IMAGE_BYTES + MULTIPART_OVERHEAD_BYTES
    )
    assert RequestBodyLimitMiddleware.limit_for("POST", f"{prefix}/items/parse") == 8 * MIB
    assert RequestBodyLimitMiddleware.limit_for("PUT", f"{prefix}/clan/courses/123") == 8 * MIB
    assert RequestBodyLimitMiddleware.limit_for("GET", f"{prefix}/items") is None
    for path in (
        f"{prefix}/items/scan", f"{prefix}/stockpiles/import-scan",
        f"{prefix}/clan/courses/media", f"{prefix}/clan/operations/123/brief",
        f"{prefix}/reports/123/discord",
    ):
        assert RequestBodyLimitMiddleware.limit_for("POST", f"{path}/") == RequestBodyLimitMiddleware.limit_for("POST", path)


def test_oversized_course_upload_is_rejected_before_body_parsing() -> None:
    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(
                f"{settings.API_V1_PREFIX}/clan/courses/media",
                content=b"x",
                headers={"Content-Length": str(MAX_IMAGE_BYTES + MULTIPART_OVERHEAD_BYTES + 1)},
            )
        assert response.status_code == 413
        assert response.json()["error"]["code"] == "request_too_large"

    asyncio.run(run())


def test_scan_trailing_slash_keeps_its_upload_limit() -> None:
    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(
                f"{settings.API_V1_PREFIX}/items/scan/",
                content=b"x",
                headers={"Content-Length": str(9 * MIB)},
            )
        assert response.status_code == 307
        assert response.headers["location"].endswith("/api/v1/items/scan")

    asyncio.run(run())


def test_oversized_chunked_json_is_rejected() -> None:
    async def chunks():
        yield b'{"text":"'
        for _ in range(9):
            yield b"a" * MIB
        yield b'"}'

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(
                f"{settings.API_V1_PREFIX}/items/parse",
                content=chunks(),
                headers={"Content-Type": "application/json"},
            )
        assert response.status_code == 413
        assert response.json()["error"]["code"] == "request_too_large"

    asyncio.run(run())


def test_oversized_chunked_course_image_is_rejected() -> None:
    async def chunks():
        yield b'--boundary\r\nContent-Disposition: form-data; name="file"; filename="image.png"\r\n'
        yield b'Content-Type: image/png\r\n\r\n'
        for _ in range(9):
            yield b"a" * MIB
        yield b'\r\n--boundary--\r\n'

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(
                f"{settings.API_V1_PREFIX}/clan/courses/media",
                content=chunks(),
                headers={"Content-Type": "multipart/form-data; boundary=boundary"},
            )
        assert response.status_code == 413
        assert response.json()["error"]["code"] == "request_too_large"

    asyncio.run(run())


def test_production_api_responses_include_hsts(monkeypatch) -> None:
    monkeypatch.setattr(settings, "ENV", "prod")

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as client:
            response = await client.get(f"{settings.API_V1_PREFIX}/health/live")
        assert response.status_code == 200
        assert response.headers["strict-transport-security"] == "max-age=31536000"

    asyncio.run(run())
