from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import settings
from app.core.i18n import Translator, normalize_locale, parse_accept_language
from app.core.limits import (
    MAX_BRIEF_IMAGES,
    MAX_IMAGE_BYTES,
    MAX_SAV_BYTES,
    MAX_STOCKPILE_IMPORT_BYTES,
    MIB,
    MULTIPART_OVERHEAD_BYTES,
)


class RequestBodyTooLarge(HTTPException):
    def __init__(self, limit_bytes: int) -> None:
        # FastAPI preserves HTTPException while it parses streaming bodies;
        # an ordinary exception is converted into a generic 400 instead of 413.
        super().__init__(status_code=413, detail="Request body too large")
        self.limit_bytes = limit_bytes
        self.limit_mb = (limit_bytes + MIB - 1) // MIB


class RequestBodyLimitMiddleware:
    """Cap API request bodies before FastAPI parses JSON or multipart."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    @staticmethod
    def limit_for(method: str, path: str) -> int | None:
        prefix = settings.API_V1_PREFIX.rstrip("/")
        # FastAPI redirects a trailing slash to the canonical route. Check the
        # same limit before that redirect so legitimate uploads are not rejected.
        path = path.rstrip("/") or "/"
        if method not in {"POST", "PUT", "PATCH", "DELETE"} or not path.startswith(f"{prefix}/"):
            return None
        if method == "POST" and path == f"{prefix}/stockpiles/import-scan":
            return MAX_STOCKPILE_IMPORT_BYTES
        if method == "POST" and path == f"{prefix}/items/scan":
            return MAX_SAV_BYTES + MULTIPART_OVERHEAD_BYTES
        if method == "POST" and path.startswith(f"{prefix}/clan/operations/") and path.endswith("/brief"):
            return MAX_BRIEF_IMAGES * MAX_IMAGE_BYTES + MULTIPART_OVERHEAD_BYTES
        if method == "POST" and path.startswith(f"{prefix}/reports/") and path.endswith("/discord"):
            return MAX_IMAGE_BYTES + MULTIPART_OVERHEAD_BYTES
        if method == "POST" and path == f"{prefix}/clan/courses/media":
            return settings.COURSE_MEDIA_MAX_BYTES + MULTIPART_OVERHEAD_BYTES
        # The largest ordinary JSON requests are capped below this (for example,
        # scan imports have their own limit); allow room for UTF-8/JSON encoding.
        return 8 * MIB

    @staticmethod
    async def send_too_large(scope: Scope, receive: Receive, send: Send, limit: int) -> None:
        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        locale_header = headers.get(b"x-locale", b"").decode("latin-1")
        accept_language = headers.get(b"accept-language", b"").decode("latin-1")
        locale = normalize_locale(locale_header) or parse_accept_language(accept_language)
        translator = Translator(locale=locale)
        limit_mb = (limit + MIB - 1) // MIB
        response = JSONResponse(
            status_code=413,
            content={
                "error": {
                    "code": "request_too_large",
                    "message": translator.t("errors.request_too_large", limit_mb=limit_mb),
                    "locale": translator.locale,
                    "params": {"limit_mb": limit_mb},
                }
            },
            headers={"Content-Language": translator.locale},
        )
        await response(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        limit = self.limit_for(scope["method"], scope["path"])
        if limit is None:
            await self.app(scope, receive, send)
            return

        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        content_length = headers.get(b"content-length", b"")
        if content_length.isdigit() and int(content_length) > limit:
            await self.send_too_large(scope, receive, send, limit)
            return

        received = 0

        async def receive_with_limit() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise RequestBodyTooLarge(limit)
            return message

        try:
            await self.app(scope, receive_with_limit, send)
        except RequestBodyTooLarge as exc:
            # The exception can be raised while Starlette is reading multipart
            # input, outside FastAPI's route-level exception handler.
            await self.send_too_large(scope, receive, send, exc.limit_bytes)
