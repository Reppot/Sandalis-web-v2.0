from __future__ import annotations

import asyncio
import logging
import mimetypes
import re
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.types import Scope

from app.api.v1.router import api_router
from app.core.config import settings
from app.core.db import dispose_engine, warmup
from app.core.errors import register_exception_handlers
from app.core.i18n import Translator, load_catalogs, normalize_locale, parse_accept_language
from app.core.request_limits import RequestBodyLimitMiddleware
from app.core.scan_import_limit import ScanImportRateLimitMiddleware
from app.services import discord_bot, game_notify, timer_alerts

logging.basicConfig(level=logging.INFO)
request_logger = logging.getLogger("app.http")


if settings.SENTRY_DSN:
    import sentry_sdk

    # только ошибки (без трассировок и персональных данных); окружение — ENV
    sentry_sdk.init(dsn=settings.SENTRY_DSN, environment=settings.ENV, traces_sample_rate=0.0, send_default_pii=False)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    load_catalogs()      # поднять все app/domain/*/locales/*.json в память (~КБ)
    await warmup()       # прогреть один коннект к Supabase
    # слэш-команды бота (идемпотентно); сбой Discord не мешает старту
    app.state.discord_commands = asyncio.get_running_loop().create_task(discord_bot.register_commands())
    # напоминания о резервных складах — фоновая проверка раз в минуту
    app.state.timer_alerts = asyncio.get_running_loop().create_task(timer_alerts.watch())
    # очки снабжения: поздравления с наградами и сводка недели в Discord
    app.state.game_notify = asyncio.get_running_loop().create_task(game_notify.watch())
    yield
    tasks = (app.state.discord_commands, app.state.timer_alerts, app.state.game_notify)
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await dispose_engine()


app = FastAPI(
    title="Sandalis API",
    version="2.0",
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(RequestBodyLimitMiddleware)
app.add_middleware(ScanImportRateLimitMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.CORS_ORIGINS),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*", "Authorization", "X-Clan-Token", "X-Locale", "Accept-Language", "X-Chronum-Request-ID"],
    expose_headers=["Content-Language", "X-Chronum-Request-ID"],
)


@app.middleware("http")
async def locale_middleware(request: Request, call_next) -> Response:
    """
    Дублирует Depends(get_translator) на уровне ASGI: нужно, чтобы exception
    handler мог локализовать ошибку, даже если упали ДО резолва зависимостей.
    """
    locale = normalize_locale(request.headers.get("X-Locale")) or parse_accept_language(
        request.headers.get("Accept-Language")
    )
    request.state.locale = locale
    request.state.translator = Translator(locale=locale)
    candidate_request_id = request.headers.get("X-Chronum-Request-ID", "")
    try:
        request_id = str(uuid.UUID(candidate_request_id)) if candidate_request_id else str(uuid.uuid4())
    except (ValueError, AttributeError):
        request_id = str(uuid.uuid4())
    request.state.request_id = request_id
    started_at = time.perf_counter()
    status_code = 500
    try:
        origin = request.headers.get("origin")
        frontend = urlsplit(settings.FRONTEND_URL)
        allowed_origins = {f"{frontend.scheme}://{frontend.netloc}", *settings.CORS_ORIGINS}
        cross_origin_cookie_write = (
            request.method not in {"GET", "HEAD", "OPTIONS"}
            and bool(request.cookies.get(settings.SESSION_COOKIE_NAME))
            and ((origin is not None and origin not in allowed_origins)
                 or (origin is None and request.headers.get("sec-fetch-site") == "cross-site"))
        )
        if cross_origin_cookie_write:
            response = JSONResponse(status_code=403, content={"error": {
                "code": "invalid_origin", "message": request.state.translator.t("errors.invalid_origin"),
                "locale": locale,
            }})
        else:
            response = await call_next(request)
        status_code = response.status_code
        response.headers.setdefault("Content-Language", locale)
        response.headers.setdefault("X-Chronum-Request-ID", request_id)
        # API и /assets отдаются через прокси Next без его заголовков — базовые ставим здесь
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if settings.ENV == "prod":
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
        if request.url.path.startswith(f"{settings.API_V1_PREFIX}/") and not request.url.path.startswith(
            f"{settings.API_V1_PREFIX}/assets/"
        ):
            response.headers["Cache-Control"] = "private, no-store"
            for name in ("Authorization", "Cookie", "X-Clan-Token"):
                response.headers.add_vary_header(name)
        return response
    finally:
        if not request.url.path.startswith(f"{settings.API_V1_PREFIX}/assets/"):
            route = re.sub(r"/[0-9a-fA-F-]{12,}(?=/|$)", "/:id", request.url.path)
            duration_ms = round((time.perf_counter() - started_at) * 1000, 1)
            session_cookie_present = bool(request.cookies.get(settings.SESSION_COOKIE_NAME))
            bearer_present = request.headers.get("authorization", "").lower().startswith("bearer ")
            request_logger.info(
                "http.request.completed request_id=%s method=%s route=%s status_code=%s duration_ms=%s session_cookie_present=%s bearer_present=%s",
                request_id,
                request.method,
                route,
                status_code,
                duration_ms,
                session_cookie_present,
                bearer_present,
            )


register_exception_handlers(app)
app.include_router(api_router, prefix=settings.API_V1_PREFIX)

# Иконки предметов, фоны разделов, логотип — файлы лежат в репозитории (backend/static),
# ссылки на них хранятся в БД (catalog_items.icon_url, app_content). Видео в git не кладём:
# его URL (Supabase Storage) тоже в app_content.
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"


# slim-образ Python не знает .webp/.svg: иначе иконки и скриншоты руководства
# уходят как application/octet-stream
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/svg+xml", ".svg")


class CachedStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers.setdefault("Cache-Control", "public, max-age=604800")
        return response


if STATIC_DIR.is_dir():
    app.mount(
        f"{settings.API_V1_PREFIX}/assets",
        CachedStaticFiles(directory=STATIC_DIR),
        name="assets",
    )
