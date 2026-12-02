from __future__ import annotations

import logging

from fastapi import Request
from sqlalchemy.exc import DBAPIError
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.config import settings
from app.core.errors import AppError, UnauthorizedError
from app.core.i18n import Translator, normalize_locale, parse_accept_language
from app.core.permissions import Scopes
from app.core.rate_limit import enforce_rate_limit
from app.core.security import Principal, decode_access_token

log = logging.getLogger(__name__)


class ScanImportRateLimitMiddleware:
    """Apply an account-wide quota before FastAPI parses the scan JSON body."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    @staticmethod
    def _identity(request: Request) -> str | None:
        authorization = request.headers.get("authorization", "")
        scheme, _, credential = authorization.partition(" ")
        if scheme.lower() == "bearer" and credential:
            try:
                principal = decode_access_token(credential.strip())
            except UnauthorizedError:
                return None
            return ScanImportRateLimitMiddleware._principal_identity(principal)

        session_cookie = request.cookies.get(settings.SESSION_COOKIE_NAME)
        if session_cookie:
            try:
                principal = decode_access_token(session_cookie)
            except UnauthorizedError:
                return None
            return ScanImportRateLimitMiddleware._principal_identity(principal)

        return None

    @staticmethod
    def _principal_identity(principal: Principal) -> str | None:
        # Guest and unrelated JWTs can be minted independently and cannot
        # import clan stockpiles; keep them on the shared IP bucket.
        if not principal.can(Scopes.STOCKPILES_ITEMS):
            return None
        return f"account:{principal.subject_type}:{principal.user_id}"

    @staticmethod
    def _translator(request: Request) -> Translator:
        locale = normalize_locale(request.headers.get("X-Locale")) or parse_accept_language(
            request.headers.get("Accept-Language")
        )
        return Translator(locale=locale)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        is_scan_import = (
            scope["type"] == "http"
            and scope["method"] == "POST"
            and scope["path"] == f"{settings.API_V1_PREFIX.rstrip('/')}/stockpiles/import-scan"
        )
        if not is_scan_import:
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive)
        identity = self._identity(request)
        is_authenticated_account = identity is not None
        try:
            await enforce_rate_limit(
                request,
                scope=(
                    "stockpiles.import-scan.account"
                    if is_authenticated_account
                    else "stockpiles.import-scan.unverified-ip"
                ),
                limit=12 if is_authenticated_account else 60,
                window_seconds=600,
                identity=identity or "anonymous",
                include_ip=not is_authenticated_account,
            )
        except AppError as exc:
            translator = self._translator(request)
            response = JSONResponse(
                status_code=exc.status_code,
                content={
                    "error": {
                        "code": exc.code,
                        "message": exc.localize(translator),
                        "locale": translator.locale,
                        "params": exc.params,
                    }
                },
                headers={**exc.headers, "Content-Language": translator.locale},
            )
            await response(scope, receive, send)
            return
        except DBAPIError:
            log.exception("Rate-limit database unavailable for stockpile scan import")
            translator = self._translator(request)
            response = JSONResponse(
                status_code=503,
                content={
                    "error": {
                        "code": "db_unavailable",
                        "message": translator.t("errors.db_unavailable"),
                        "locale": translator.locale,
                    }
                },
                headers={"Retry-After": "3", "Content-Language": translator.locale},
            )
            await response(scope, receive, send)
            return

        await self.app(scope, receive, send)
