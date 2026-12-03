from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.permissions import ClanRole


class MeRead(BaseModel):
    """Кто я и что мне можно — зеркало Principal для фронта."""
    model_config = ConfigDict(frozen=True)

    subject_type: Literal["user", "clan_token", "guest"]
    user_id: str
    clan_id: str
    role: ClanRole
    scopes: list[str]
    display_name: str | None
    avatar_url: str | None = None   # Discord CDN; None у dev/invite-юзеров и clan_token
    locale: str | None = None       # язык интерфейса из профиля (users.preferred_locale)
    site_admin: bool = False        # разработчик сайта: может войти в любой клан
    developer: bool = False         # сейчас в клане в режиме разработчика


class DeveloperClanRead(BaseModel):
    id: str
    name: str
    icon_url: str | None
    members: int
    discord_linked: bool


class DeveloperEnter(BaseModel):
    clan_id: str = Field(min_length=1, max_length=64)


class LocaleUpdate(BaseModel):
    """Язык интерфейса пользователя: ru / en / cs (settings.SUPPORTED_LOCALES)."""
    model_config = ConfigDict(extra="forbid")

    locale: Annotated[str, Field(min_length=2, max_length=8)]


class DevTokenRequest(BaseModel):
    """Выдача токена для разработки вне production."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    user_id: Annotated[str, Field(min_length=1, max_length=64)]
    clan_id: Annotated[str, Field(min_length=1, max_length=64)]
    role: ClanRole = ClanRole.MEMBER
    display_name: Annotated[str | None, Field(default=None, max_length=120)]
    # удобство для dev-flow: создать клан/юзера/membership, если их ещё нет
    upsert: bool = True


class TokenResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int          # секунды
    me: MeRead
    message: str             # локализованное уведомление


class DesktopHandoffIssue(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    code_challenge: Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$")]


class DesktopHandoffIssued(BaseModel):
    code: str
    expires_in: int


class DesktopHandoffExchange(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    code: Annotated[str, Field(min_length=40, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")]
    code_verifier: Annotated[str, Field(min_length=43, max_length=128, pattern=r"^[A-Za-z0-9._~-]+$")]


class DesktopHandoffToken(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
    clan_id: str
    clan_name: str
    display_name: str


class DiscordUserProfile(BaseModel):
    """Нормализованный профиль Discord (GET /users/@me, scope=identify)."""
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    id: Annotated[str, Field(min_length=1, max_length=64)]
    username: Annotated[str, Field(default="", max_length=120)]
    global_name: Annotated[str | None, Field(default=None, max_length=120)]
    avatar: Annotated[str | None, Field(default=None, max_length=128)]
    locale: Annotated[str | None, Field(default=None, max_length=8)]

    @field_validator("id", "username", "global_name", "avatar", "locale", mode="before")
    @classmethod
    def _coerce_str(cls, value: object) -> object:
        # Discord присылает строки, но number-safe парсинг дешевле 500-ки.
        if value is None or isinstance(value, str):
            return value
        return str(value)

    @property
    def display_name(self) -> str:
        return self.global_name or self.username or self.id


class DiscordGuild(BaseModel):
    """Сервер из GET /users/@me/guilds (scope=guilds)."""
    model_config = ConfigDict(extra="ignore")

    id: str
    name: str = ""
    icon: str | None = None
    owner: bool = False

    @field_validator("id", mode="before")
    @classmethod
    def _id_str(cls, value: object) -> object:
        return value if isinstance(value, str) else str(value)

    @property
    def icon_url(self) -> str | None:
        return f"https://cdn.discordapp.com/icons/{self.id}/{self.icon}.png" if self.icon else None


class SetupGuildRead(BaseModel):
    id: str
    name: str
    icon_url: str | None
    clan_id: str | None          # уже привязан к клану терминала
    clan_name: str | None


class SetupMembershipRead(BaseModel):
    clan_id: str
    clan_name: str
    role: ClanRole


class SetupJoinRole(BaseModel):
    name: str
    color: int
    level: str


class SetupJoinRead(BaseModel):
    """Клан сервера, где пользователь участник и командир уже добавил бота."""
    clan_id: str
    name: str
    icon_url: str | None
    level: str                      # basic | medium | high — по ролям пользователя
    roles: list[SetupJoinRole]


class DiscordSetupRead(BaseModel):
    """Незавершённый Discord-вход: свои серверы, кланы для вступления, свои кланы."""
    display_name: str
    avatar_url: str | None
    guilds: list[SetupGuildRead]
    joins: list[SetupJoinRead]
    memberships: list[SetupMembershipRead]


class DiscordSetupSelect(BaseModel):
    model_config = ConfigDict(extra="forbid")

    guild_id: Annotated[str | None, Field(default=None, max_length=32)]
    faction: Literal["wardens", "colonials"] | None = None
    clan_id: Annotated[str | None, Field(default=None, max_length=64)]
    join_clan_id: Annotated[str | None, Field(default=None, max_length=64)]


class DiscordTokenResponse(BaseModel):
    """Ответ POST {DISCORD_API_BASE_URL}/oauth2/token."""
    model_config = ConfigDict(extra="ignore")

    access_token: str
    token_type: str = "Bearer"
    expires_in: int = 604800
    refresh_token: str | None = None
    scope: str | None = None


class ClanApiTokenCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    label: Annotated[str, Field(min_length=1, max_length=64)]
    role: ClanRole = ClanRole.GUEST
    expires_in_hours: Annotated[int | None, Field(default=None, gt=0, le=24 * 365)]


class ClanApiTokenCreated(BaseModel):
    id: str
    label: str
    role: ClanRole
    expires_at: datetime | None
    raw_token: str           # показывается ОДИН раз, хранится только sha256
    message: str


class ClanApiTokenRead(BaseModel):
    id: str
    label: str
    role: ClanRole
    created_at: datetime
    expires_at: datetime | None
    revoked_at: datetime | None
