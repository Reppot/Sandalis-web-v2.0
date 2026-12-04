from __future__ import annotations

from functools import lru_cache
from ipaddress import ip_address
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.permissions import ClanRole


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", extra="ignore", case_sensitive=False
    )

    ENV: Literal["local", "staging", "prod"] = "local"
    API_V1_PREFIX: str = "/api/v1"

    # --- DB -------------------------------------------------------------
    DATABASE_URL: str                      # postgresql+asyncpg://...
    DB_USE_PGBOUNCER: bool = False         # True для Supabase pooler (порт 6543)
    DB_POOL_SIZE: int = 3
    DB_MAX_OVERFLOW: int = 2
    DB_POOL_RECYCLE: int = 1800
    # Reverse proxies permitted to supply x-chronum-client-ip; production's Next
    # proxy and local development both connect to the API over loopback.
    TRUSTED_PROXY_IPS: str = "127.0.0.1,::1"
    DB_POOL_TIMEOUT: int = 10
    DB_CONNECT_TIMEOUT: int = 10
    DB_COMMAND_TIMEOUT: int = 30
    SQL_ECHO: bool = False
    # Disable scheduled notifications on a preview replica sharing a database.
    BACKGROUND_JOBS_ENABLED: bool = True

    # --- Course media ---------------------------------------------------
    # Private Supabase Storage in production; local filesystem only in ENV=local.
    SUPABASE_URL: str = ""
    SUPABASE_SECRET_KEY: str = ""
    COURSE_MEDIA_BUCKET: str = "clan-course-media"
    COURSE_MEDIA_LOCAL_DIR: str = ".data/course-media"
    COURSE_MEDIA_MAX_BYTES: int = Field(default=8 * 1024 * 1024, gt=0, le=8 * 1024 * 1024)

    # --- Auth -----------------------------------------------------------
    JWT_SECRET: str
    JWT_ALG: Literal["HS256", "HS384", "HS512"] = "HS256"
    JWT_ISSUER: str = "sandalis"
    JWT_AUDIENCE: str = "sandalis-web"
    ACCESS_TOKEN_TTL_MIN: int = 60
    SESSION_COOKIE_NAME: str = "sandalis_session"
    CLAN_TOKEN_HEADER: str = "X-Clan-Token"

    # Служебный ключ для dev-auth вне production. В ENV=prod dev-ручки
    # запрещены безусловно, даже если этот ключ задан.
    DEV_AUTH_SECRET: str | None = None
    DEV_AUTH_HEADER: str = "X-Dev-Auth-Key"

    # --- OAuth / Discord ------------------------------------------------
    # Пустые CLIENT_ID/CLIENT_SECRET -> /auth/discord/login отвечает 503
    # «discord.disabled» (фича выключена, а не сломана).
    DISCORD_API_BASE_URL: str = "https://discord.com/api/v10"
    DISCORD_AUTHORIZE_URL: str = "https://discord.com/oauth2/authorize"
    DISCORD_CLIENT_ID: str = ""
    DISCORD_CLIENT_SECRET: str = ""
    DISCORD_REDIRECT_URI: str = ""
    DISCORD_OAUTH_STATE_TTL_SEC: int = 600   # срок жизни подписанного state
    # Токен бота: роли сервера для сопоставления, посты заказов с кнопками, слэш-команды.
    # Пусто — сопоставление по ролям недоступно, заказы уходят через вебхук.
    DISCORD_BOT_TOKEN: str = ""
    # публичный ключ приложения (Developer Portal → General Information): подпись запросов
    # на /discord/interactions — кнопки на постах заказов и слэш-команды
    DISCORD_PUBLIC_KEY: str = ""
    # Sentry: ошибки сервера (пусто — выключено). Персональные данные не отправляются.
    SENTRY_DSN: str = ""
    # Web Push (уведомления в браузере): ключи VAPID; пусто — push выключен
    VAPID_PUBLIC_KEY: str = ""
    VAPID_PRIVATE_KEY: str = ""
    VAPID_SUBJECT: str = "mailto:admin@sindaris.app"

    # --- Frontend / session-cookie --------------------------------------
    FRONTEND_URL: str = "http://localhost:3000"
    # Same-origin proxy needs no CORS; direct cross-origin clients must opt in.
    CORS_ORIGINS: list[str] = []
    SESSION_TTL_MINUTES: int = 60            # Max-Age куки = TTL * 60
    AUTH_MEMBERSHIP_CHECK: bool = True        # актуальные роли/членство проверяются для JWT-запросов
    COOKIE_SECURE: bool = False              # в prod -> true
    COOKIE_SAMESITE: Literal["lax", "strict", "none"] = "lax"

    # --- Bootstrap-аренда ------------------------------------------------
    # Основной клан сайта: его admin+ правят глобальный контент. Discord-юзеров сюда больше НЕ
    # принимают автоматически: владелец сервера создаёт клан сам, остальные
    # вступают по invite-ссылке.
    DEFAULT_CLAN_ID: str | None = None
    DEFAULT_CLAN_ROLE: ClanRole = ClanRole.GUEST   # устарело: авто-вступление отключено
    # Гостевой доступ (POST /auth/guest): только инструменты и каталог. Гость живёт
    # в пустом изолированном арендаторе GUEST_CLAN_SENTINEL и не видит данных кланов.
    GUEST_ACCESS_ENABLED: bool = True
    # Discord ID владельцев сайта через запятую: они читают всю обратную связь
    FEEDBACK_ADMIN_IDS: str = ""
    GUEST_TOKEN_TTL_MIN: int = 720
    # Сколько живёт выбор сервера после Discord-входа (подписанная кука).
    DISCORD_SETUP_TTL_SEC: int = 900
    # Глобальный контент (видео входа, ссылки, обучение) правят admin+ только этого
    # клана. Пусто -> DEFAULT_CLAN_ID.
    CONTENT_ADMIN_CLAN_ID: str | None = None

    # --- i18n -----------------------------------------------------------
    DEFAULT_LOCALE: str = "en"
    SUPPORTED_LOCALES: tuple[str, ...] = ("ru", "en", "uk", "de", "pl", "fr", "es", "pt", "cs", "zh")
    I18N_HOT_RELOAD: bool = Field(default=False)  # True только локально


    @model_validator(mode="after")
    def require_secure_production_jwt_secret(self) -> "Settings":
        if self.ENV == "prod":
            minimum_bytes = {"HS256": 32, "HS384": 48, "HS512": 64}[self.JWT_ALG]
            if len(self.JWT_SECRET.encode("utf-8")) < minimum_bytes:
                raise ValueError(
                    f"JWT_SECRET must be at least {minimum_bytes} bytes for {self.JWT_ALG} when ENV=prod"
                )
            if self.JWT_SECRET.strip().lower().startswith(("change-me", "changeme", "replace-me", "your-secret")):
                raise ValueError("JWT_SECRET must not be a placeholder when ENV=prod")
            try:
                frontend = urlsplit(self.FRONTEND_URL)
                host = (frontend.hostname or "").lower().rstrip(".")
                local_host = host == "localhost" or host.endswith(".localhost")
                try:
                    local_host = local_host or ip_address(host).is_loopback
                except ValueError:
                    pass
                if (frontend.scheme != "https" or not host or local_host or frontend.username or
                        frontend.password or frontend.path not in ("", "/") or frontend.query or frontend.fragment):
                    raise ValueError
                _ = frontend.port  # force validation of an explicitly supplied port
            except ValueError:
                raise ValueError("FRONTEND_URL must be a non-local HTTPS origin when ENV=prod") from None
            # A copied local example must never silently issue insecure production cookies.
            self.COOKIE_SECURE = True
        return self


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]


settings = get_settings()
