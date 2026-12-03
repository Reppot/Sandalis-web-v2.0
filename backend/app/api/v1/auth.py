from __future__ import annotations

import base64
import hashlib
import logging
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from fastapi import APIRouter, Cookie, Depends, Header, Query, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    ClanSession,
    CurrentPrincipal,
    DbDep,
    PermissionChecker,
    domain_translator,
)
from app.core.config import settings
from app.core.errors import AppError, NotFoundError, PermissionDeniedError, UnauthorizedError
from app.core.i18n import Translator, normalize_locale
from app.core.rate_limit import enforce_rate_limit
from app.core.permissions import ALL_PERMISSIONS, ClanRole, Scopes, has_scope, scopes_for
from app.core.security import Principal, decode_access_token, hash_access_token, is_site_admin, issue_access_token
from app.core.tenancy import bypass_clan_filter
from app.models.desktop_handoff import DesktopAuthHandoff
from app.models.discord_oauth_state import ConsumedDiscordOAuthState
from app.models.rbac import Clan, ClanMembership, User
from app.models.revoked_session import RevokedSession
from app.models.setup import DiscordSetup
from app.schemas.auth import (
    ClanApiTokenCreate,
    ClanApiTokenCreated,
    ClanApiTokenRead,
    DeveloperClanRead,
    DeveloperEnter,
    DevTokenRequest,
    DesktopHandoffExchange,
    DesktopHandoffIssue,
    DesktopHandoffIssued,
    DesktopHandoffToken,
    DiscordSetupRead,
    DiscordSetupSelect,
    LocaleUpdate,
    MeRead,
    TokenResponse,
)
from app.schemas.common import Page
from app.services.auth import GUEST_CLAN_SENTINEL, AuthService
from app.services.discord_oauth import (
    OAuthState,
    avatar_url,
    build_authorize_url,
    error_redirect_url,
    exchange_code,
    fetch_user_guilds,
    owned_guilds,
    fetch_profile,
    make_state,
    safe_return_to,
    seal,
    setup_redirect_url,
    unseal,
    verify_state,
)

log = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])

AuthTranslator = Annotated[Translator, Depends(domain_translator("auth"))]


async def get_auth_service(session: DbDep, translator: AuthTranslator) -> AuthService:
    # bootstrap-сервису хватает «сырой» сессии — клан ещё не аутентифицирован
    return AuthService(session, translator)


AuthServiceDep = Annotated[AuthService, Depends(get_auth_service)]


def _discord_setup_redirect(return_to: str | None) -> str:
    """Return the user to the initiating page while preserving the setup marker."""
    if not return_to:
        return setup_redirect_url()
    target = urlsplit(safe_return_to(return_to))
    query = dict(parse_qsl(target.query, keep_blank_values=True))
    query["setup"] = "guild"
    return urlunsplit((target.scheme, target.netloc, target.path, urlencode(query), ""))


# ---------------- session cookie ------------------------------------------- #
def _set_session_cookie(response: Response, token: str) -> None:
    """Stateless JWT в HttpOnly-куке: /me и все доменные ручки читают её сами
    (get_principal проверяет Bearer -> session cookie -> X-Clan-Token)."""
    ttl_sec = settings.SESSION_TTL_MINUTES * 60
    response.set_cookie(
        key=settings.SESSION_COOKIE_NAME,
        value=token,
        max_age=ttl_sec,
        expires=ttl_sec,
        path="/",
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
    )


SETUP_COOKIE = "sindaris_discord_setup"
OAUTH_STATE_COOKIE = "sindaris_discord_oauth_state"


def _oauth_state_cookie_name(nonce: str) -> str:
    return f"{OAUTH_STATE_COOKIE}_{nonce}"


def _set_oauth_state_cookie(response: Response, nonce: str) -> None:
    response.set_cookie(
        key=_oauth_state_cookie_name(nonce),
        value=nonce,
        max_age=settings.DISCORD_OAUTH_STATE_TTL_SEC,
        path=f"{settings.API_V1_PREFIX}/auth/discord/callback",
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite="lax",
    )


def _clear_oauth_state_cookie(response: Response, cookie_name: str | None) -> None:
    if not cookie_name:
        return
    response.delete_cookie(
        key=cookie_name,
        path=f"{settings.API_V1_PREFIX}/auth/discord/callback",
        secure=settings.COOKIE_SECURE,
        httponly=True,
        samesite="lax",
    )


async def _consume_oauth_state(
    session: AsyncSession, request: Request, raw_state: str | None,
) -> tuple[OAuthState, str]:
    oauth_state = verify_state(raw_state)
    cookie_name = _oauth_state_cookie_name(oauth_state.nonce)
    cookie_value = request.cookies.get(cookie_name)
    if cookie_value is None:
        # States issued before deployment used a single cookie. Accept it only
        # while its original signed state remains valid.
        cookie_name = OAUTH_STATE_COOKIE
        cookie_value = request.cookies.get(cookie_name)
    invalid = UnauthorizedError(
        message_key="discord.state_invalid", domain="auth", code="state_invalid"
    )
    if not cookie_value or not secrets.compare_digest(
        oauth_state.nonce.encode("utf-8"), cookie_value.encode("utf-8")
    ):
        raise invalid

    # verify_state accepts exp through the entire final second. Keep the
    # marker until that second has elapsed so cleanup cannot permit a replay.
    expires_at = datetime.fromtimestamp(oauth_state.expires_at + 1, UTC)
    now = datetime.now(UTC)
    if expires_at <= now:
        raise invalid
    await session.execute(
        delete(ConsumedDiscordOAuthState).where(ConsumedDiscordOAuthState.expires_at <= now)
    )
    nonce_hash = hashlib.sha256(oauth_state.nonce.encode("utf-8")).hexdigest()
    inserted = await session.execute(
        insert(ConsumedDiscordOAuthState)
        .values(nonce_hash=nonce_hash, expires_at=expires_at)
        .on_conflict_do_nothing()
        .returning(ConsumedDiscordOAuthState.nonce_hash)
    )
    if inserted.scalar_one_or_none() is None:
        raise invalid

    # Commit before the external exchange: even failed exchanges cannot reuse
    # this state, and other workers observe the reservation immediately.
    await session.commit()
    return oauth_state, cookie_name


def _set_setup_cookie(response: Response, value: str) -> None:
    """Подписанный (HMAC) незавершённый вход: профиль + серверы-во-владении.
    Живёт DISCORD_SETUP_TTL_SEC и стирается при выборе сервера."""
    response.set_cookie(
        key=SETUP_COOKIE,
        value=value,
        max_age=settings.DISCORD_SETUP_TTL_SEC,
        path="/",
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
    )


async def _store_setup(session: AsyncSession, body: dict) -> str:
    """Состояние выбора сервера — в БД, в куку только подписанный id: список
    серверов и ролей у владельцев многих серверов не влезает в лимит куки ~4 КБ."""
    now = datetime.now(UTC)
    await session.execute(delete(DiscordSetup).where(DiscordSetup.expires_at < now))
    sid = secrets.token_urlsafe(24)
    session.add(DiscordSetup(
        id=sid, payload=body, expires_at=now + timedelta(seconds=settings.DISCORD_SETUP_TTL_SEC),
    ))
    await session.flush()
    return seal({"sid": sid}, settings.DISCORD_SETUP_TTL_SEC)


async def _setup_row(session: AsyncSession, raw: str | None) -> DiscordSetup:
    sealed = unseal(raw)
    row = await session.get(DiscordSetup, sealed["sid"]) if sealed and isinstance(sealed.get("sid"), str) else None
    body = row.payload if row is not None and row.expires_at > datetime.now(UTC) else None
    if not body or not isinstance(body.get("uid"), str) or not isinstance(body.get("guilds"), list):
        raise UnauthorizedError(message_key="setup.expired", domain="auth", code="setup_expired")
    return row


# ---------------- current principal ----------------------------------------- #
@router.get("/me", response_model=MeRead, summary="Кто я: user/clan/role/scopes/avatar")
async def read_me(principal: CurrentPrincipal, session: DbDep) -> MeRead:
    avatar: str | None = None
    locale: str | None = None
    if principal.subject_type == "user":
        # User глобальный (не clan-scoped) — аватар и язык в JWT не кладём, читаем из БД
        row = (
            await session.execute(
                select(User.avatar_url, User.preferred_locale).where(User.id == principal.user_id)
            )
        ).first()
        if row:
            avatar, locale = row
    return _me(principal, avatar, locale)


def _me(principal: Principal, avatar: str | None, locale: str | None) -> MeRead:
    return MeRead(
        site_admin=principal.subject_type == "user" and is_site_admin(principal.user_id),
        developer=principal.developer,
        subject_type=principal.subject_type,
        user_id=principal.user_id,
        clan_id=principal.clan_id,
        role=principal.role,
        scopes=sorted(principal.scopes),
        display_name=principal.display_name,
        avatar_url=avatar,
        locale=locale,
    )


@router.put("/me/locale", response_model=MeRead, summary="Сменить язык интерфейса (ru/en/cs)")
async def update_locale(
    payload: LocaleUpdate, principal: CurrentPrincipal, session: DbDep
) -> MeRead:
    locale = normalize_locale(payload.locale)
    if locale is None:
        raise AppError(
            message_key="errors.validation", code="unsupported_locale",
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, params={},
        )
    avatar: str | None = None
    if principal.subject_type == "user":
        user = await session.get(User, principal.user_id)
        if user is not None:
            user.preferred_locale = locale
            avatar = user.avatar_url
            await session.commit()
    # clan_token (бот) профиля не имеет — язык живёт только на клиенте
    return _me(principal, avatar, locale)


def _require_dev(dev_auth_key: str | None) -> None:
    """Developer sign-in helpers are unavailable in production under all configurations."""
    if settings.ENV == "prod":
        raise PermissionDeniedError(message_key="dev.disabled", domain="auth", params={})
    if settings.DEV_AUTH_SECRET:
        if not secrets.compare_digest(dev_auth_key or "", settings.DEV_AUTH_SECRET):
            raise PermissionDeniedError(message_key="dev.forbidden", domain="auth", params={})


# ---------------- token issuance -------------------------------------------- #
@router.post(
    "/dev-token",
    response_model=TokenResponse,
    summary="DEV/ADMIN-выдача JWT (только ENV != prod)",
)
async def issue_dev_token(
    request: Request,
    payload: DevTokenRequest,
    response: Response,
    service: AuthServiceDep,
    translator: AuthTranslator,
    dev_auth_key: Annotated[str | None, Header(alias=settings.DEV_AUTH_HEADER)] = None,
) -> TokenResponse:
    _require_dev(dev_auth_key)
    await enforce_rate_limit(request, scope="auth.dev-token", limit=10, window_seconds=600)
    token = await service.issue_dev_token(payload, translator.locale)
    _set_session_cookie(response, token.access_token)
    return token


@router.post(
    "/guest",
    response_model=TokenResponse,
    summary="Гостевой доступ: инструменты и каталог, без данных какого-либо клана",
)
async def guest_login(request: Request, response: Response, service: AuthServiceDep) -> TokenResponse:
    await enforce_rate_limit(request, scope="auth.guest", limit=20, window_seconds=900)
    token = service.issue_guest_token()
    _set_session_cookie(response, token.access_token)
    return token


@router.post(
    "/clan-token",
    response_model=ClanApiTokenCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Выпуск кланового API-токена (X-Clan-Token) для ботов",
)
async def create_clan_token(
    payload: ClanApiTokenCreate,
    service: AuthServiceDep,
    principal: Annotated[Principal, Depends(PermissionChecker([Scopes.CLAN_TOKENS]))],
) -> ClanApiTokenCreated:
    created = await service.create_clan_api_token(principal, payload)
    from app.services import audit

    await audit.record(principal.clan_id, principal, "tokens.create", label=created.label, role=created.role.value)
    return created


@router.get("/clan-token", response_model=list[ClanApiTokenRead], summary="Список API-токенов клана")
async def list_clan_tokens(
    service: AuthServiceDep,
    principal: Annotated[Principal, Depends(PermissionChecker([Scopes.CLAN_TOKENS]))],
) -> list[ClanApiTokenRead]:
    return await service.list_clan_api_tokens(principal)


@router.delete("/clan-token/{token_id}", status_code=status.HTTP_204_NO_CONTENT,
               summary="Отозвать API-токен клана")
async def revoke_clan_token(
    token_id: uuid.UUID,
    service: AuthServiceDep,
    principal: Annotated[Principal, Depends(PermissionChecker([Scopes.CLAN_TOKENS]))],
) -> Response:
    await service.revoke_clan_api_token(principal, token_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------- Discord OAuth --------------------------------------------- #
@router.get(
    "/discord/login",
    summary="Начать Discord OAuth2: 302 на Discord c подписанным state",
    description="Без DISCORD_CLIENT_ID/DISCORD_CLIENT_SECRET отвечает 503 discord.disabled.",
    responses={
        302: {"description": "Redirect to Discord authorize URL"},
        503: {"description": "Discord OAuth is not configured"},
    },
)
async def discord_login(
    request: Request,
    clan_id: Annotated[str | None, Query(max_length=64)] = None,
    return_to: Annotated[str | None, Query(max_length=512)] = None,
    select_server: Annotated[bool, Query()] = False,
) -> Response:
    await enforce_rate_limit(request, scope="auth.discord-login", limit=20, window_seconds=600)
    if not settings.DISCORD_CLIENT_ID or not settings.DISCORD_CLIENT_SECRET:
        raise AppError(
            message_key="discord.disabled",
            domain="auth",
            code="disabled",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            params={},
        )
    state = make_state(clan_id=clan_id, return_to=return_to, select_server=select_server)
    redirect = RedirectResponse(build_authorize_url(state), status_code=status.HTTP_302_FOUND)
    _set_oauth_state_cookie(redirect, verify_state(state).nonce)
    return redirect


@router.get(
    "/discord/callback",
    summary="OAuth2 callback: state -> token -> profile -> JWT (cookie или Bearer)",
    description=(
        "По умолчанию ставит session-cookie и делает 302 на FRONTEND_URL "
        "(или безопасный return_to из state). `?response=json` возвращает TokenResponse."
    ),
    responses={
        200: {"model": TokenResponse, "description": "response=json"},
        302: {"description": "Cookie + redirect to FRONTEND_URL"},
    },
)
async def discord_callback(
    request: Request,
    service: AuthServiceDep,
    translator: AuthTranslator,
    code: Annotated[str | None, Query(max_length=512)] = None,
    state: Annotated[str | None, Query(max_length=4096)] = None,
    response_mode: Annotated[str | None, Query(alias="response", max_length=16)] = None,
    discord_error: Annotated[str | None, Query(alias="error", max_length=128)] = None,
) -> Response:
    await enforce_rate_limit(request, scope="auth.discord-callback", limit=20, window_seconds=600)
    json_mode = response_mode == "json"
    state_cookie_name: str | None = None

    try:
        # Discord редиректит с ?error=... при отказе пользователя — это тот же
        # «обмен не состоялся», а не 500.
        if discord_error or not code:
            try:
                _, state_cookie_name = await _consume_oauth_state(service.session, request, state)
            except UnauthorizedError:
                # Missing or unbound state cannot cancel another tab's login.
                pass
            raise AppError(
                message_key="discord.exchange_failed",
                domain="auth",
                code="exchange_failed",
                status_code=502,
                params={},
            )

        oauth_state, state_cookie_name = await _consume_oauth_state(service.session, request, state)
        token = await exchange_code(code)
        profile = await fetch_profile(token.access_token)
        await service.upsert_discord_user(
            user_id=profile.id,
            display_name=profile.display_name,
            avatar_url=avatar_url(profile),
            locale=profile.locale,
        )

        # серверы пользователя: свои (создать клан), кланы с ботом (вступить),
        # и пересчёт уровня доступа там, где он уже состоит
        guilds = await fetch_user_guilds(token.access_token)
        await service.refresh_clan_identity(guilds)
        await service.sync_discord_roles(
            user_id=profile.id, access_token=token.access_token, guild_ids=[g.id for g in guilds],
        )

        owned = [] if oauth_state.clan_id else owned_guilds(guilds)
        joins = [] if oauth_state.clan_id else await service.joinable_clans(
            user_id=profile.id, access_token=token.access_token, guilds=guilds,
        )
        if owned or joins or oauth_state.select_server:
            # владелец серверов: выбор сервера клана (или уже существующего клана)
            setup = await _store_setup(
                service.session,
                {
                    "uid": profile.id,
                    "name": profile.display_name,
                    "avatar": avatar_url(profile),
                    "guilds": [
                        {"id": g.id, "name": g.name, "icon_url": g.icon_url} for g in owned
                    ],
                    "joins": joins,
                },
            )
            await service.commit()
            if json_mode:
                body = JSONResponse(
                    {"setup_required": True}, status_code=status.HTTP_202_ACCEPTED
                )
            else:
                body = RedirectResponse(
                    _discord_setup_redirect(oauth_state.return_to), status_code=status.HTTP_302_FOUND
                )
            _set_setup_cookie(body, setup)
            _clear_oauth_state_cookie(body, state_cookie_name)
            return body
        membership = await service.resolve_discord_membership(
            user_id=profile.id,
            display_name=profile.display_name,
            clan_id=oauth_state.clan_id,
        )

        token_response = service.issue_token(membership, profile.id, profile.display_name)
        token_response.message = translator.t(
            "discord.signed_in", domain="auth", name=profile.display_name
        )
        await service.commit()
    except AppError as exc:
        if json_mode:
            raise                      # стандартный JSON-envelope проекта
        redirect = RedirectResponse(error_redirect_url(exc.code), status_code=status.HTTP_302_FOUND)
        _clear_oauth_state_cookie(redirect, state_cookie_name)
        return redirect

    if json_mode:
        body = JSONResponse(token_response.model_dump(mode="json"), status_code=status.HTTP_200_OK)
        _set_session_cookie(body, token_response.access_token)
        _clear_oauth_state_cookie(body, state_cookie_name)
        return body

    redirect = RedirectResponse(
        safe_return_to(oauth_state.return_to), status_code=status.HTTP_302_FOUND
    )
    _set_session_cookie(redirect, token_response.access_token)
    _clear_oauth_state_cookie(redirect, state_cookie_name)
    return redirect


@router.post(
    "/discord/dev-setup",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="DEV: незавершённый Discord-вход без Discord (скриншоты руководства, тесты)",
)
async def discord_dev_setup(
    payload: dict,
    response: Response,
    service: AuthServiceDep,
    dev_auth_key: Annotated[str | None, Header(alias=settings.DEV_AUTH_HEADER)] = None,
) -> Response:
    _require_dev(dev_auth_key)
    if not isinstance(payload.get("uid"), str) or not isinstance(payload.get("guilds"), list):
        raise AppError(message_key="setup.nothing_selected", domain="auth", code="validation_error",
                       status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, params={})
    setup = await _store_setup(service.session, payload)
    await service.commit()
    response.status_code = status.HTTP_204_NO_CONTENT
    _set_setup_cookie(response, setup)
    return response


@router.get(
    "/discord/setup",
    response_model=DiscordSetupRead,
    summary="Незавершённый Discord-вход: серверы во владении и кланы пользователя",
)
async def discord_setup(
    service: AuthServiceDep,
    setup_cookie: Annotated[str | None, Cookie(alias=SETUP_COOKIE)] = None,
) -> DiscordSetupRead:
    body = (await _setup_row(service.session, setup_cookie)).payload
    guilds, memberships = await service.setup_options(user_id=body["uid"], guilds=body["guilds"])
    return DiscordSetupRead(
        display_name=body.get("name") or body["uid"],
        avatar_url=body.get("avatar"),
        guilds=guilds,
        joins=body.get("joins") or [],
        memberships=memberships,
    )


@router.post(
    "/discord/setup",
    response_model=TokenResponse,
    summary="Выбрать сервер клана (станете owner) или существующий клан",
)
async def discord_setup_select(
    payload: DiscordSetupSelect,
    response: Response,
    service: AuthServiceDep,
    translator: AuthTranslator,
    setup_cookie: Annotated[str | None, Cookie(alias=SETUP_COOKIE)] = None,
) -> TokenResponse:
    row = await _setup_row(service.session, setup_cookie)
    body = row.payload
    user_id, name = body["uid"], body.get("name") or body["uid"]
    if payload.guild_id:
        guild = next((g for g in body["guilds"] if g.get("id") == payload.guild_id), None)
        if guild is None:
            raise PermissionDeniedError(message_key="setup.guild_not_owned", domain="auth", params={})
        try:
            membership, clan_name = await service.claim_guild(
                user_id=user_id, display_name=name, guild=guild, faction=payload.faction
            )
        except ValueError:
            raise AppError(
                message_key="setup.faction_required", domain="auth", code="validation_error",
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, params={},
            ) from None
        message = translator.t("setup.clan_created", domain="auth", clan=clan_name)
    elif payload.join_clan_id:
        join = next((j for j in body.get("joins") or [] if j.get("clan_id") == payload.join_clan_id), None)
        if join is None:
            raise PermissionDeniedError(message_key="setup.clan_not_member", domain="auth", params={})
        membership, clan_name = await service.join_clan(user_id=user_id, display_name=name, join=join)
        message = translator.t("setup.joined", domain="auth", clan=clan_name)
    elif payload.clan_id:
        try:
            membership = await service.resolve_discord_membership(
                user_id=user_id, display_name=name, clan_id=payload.clan_id
            )
        except PermissionDeniedError:
            raise PermissionDeniedError(
                message_key="setup.clan_not_member", domain="auth", params={}
            ) from None
        message = translator.t("setup.signed_in", domain="auth", name=name)
    else:
        raise AppError(
            message_key="setup.nothing_selected", domain="auth", code="validation_error",
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, params={},
        )

    token = service.issue_token(membership, user_id, name)
    token.message = message
    await service.session.delete(row)
    await service.commit()
    _set_session_cookie(response, token.access_token)
    response.delete_cookie(key=SETUP_COOKIE, path="/")
    return token


# ---------------- Chronum Light: browser-to-native one-time handoff --------- #
DESKTOP_HANDOFF_TTL_SEC = 120
DESKTOP_LIGHT_TOKEN_TTL_MIN = 15


@router.post(
    "/desktop-light/handoff",
    response_model=DesktopHandoffIssued,
    summary="Issue one-time PKCE handoff code for Chronum Light",
    responses={401: {"description": "A valid signed-in clan session is required"}},
)
async def issue_desktop_light_handoff(
    payload: DesktopHandoffIssue,
    principal: Annotated[Principal, Depends(PermissionChecker([Scopes.STOCKPILES_ITEMS]))],
    session: DbDep,
) -> DesktopHandoffIssued:
    if principal.subject_type != "user" or principal.developer or principal.desktop_scan:
        raise PermissionDeniedError()

    now = datetime.now(UTC)
    await session.execute(delete(DesktopAuthHandoff).where(DesktopAuthHandoff.expires_at <= now))
    code = secrets.token_urlsafe(32)
    session.add(DesktopAuthHandoff(
        code_hash=hashlib.sha256(code.encode("ascii")).hexdigest(),
        user_id=principal.user_id,
        clan_id=principal.clan_id,
        pkce_challenge=payload.code_challenge,
        expires_at=now + timedelta(seconds=DESKTOP_HANDOFF_TTL_SEC),
    ))
    await session.commit()
    return DesktopHandoffIssued(code=code, expires_in=DESKTOP_HANDOFF_TTL_SEC)


@router.post(
    "/desktop-light/exchange",
    response_model=DesktopHandoffToken,
    summary="Exchange a single-use PKCE code for a restricted Chronum Light token",
)
async def exchange_desktop_light_handoff(
    payload: DesktopHandoffExchange,
    session: DbDep,
) -> DesktopHandoffToken:
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(payload.code_verifier.encode("ascii")).digest()
    ).decode("ascii").rstrip("=")
    now = datetime.now(UTC)
    row = (await session.execute(
        update(DesktopAuthHandoff)
        .where(
            DesktopAuthHandoff.code_hash == hashlib.sha256(payload.code.encode("ascii")).hexdigest(),
            DesktopAuthHandoff.pkce_challenge == challenge,
            DesktopAuthHandoff.expires_at > now,
            DesktopAuthHandoff.consumed_at.is_(None),
        )
        .values(consumed_at=now)
        .returning(DesktopAuthHandoff.user_id, DesktopAuthHandoff.clan_id)
        .execution_options(synchronize_session=False)
    )).first()
    if row is None:
        raise UnauthorizedError(code="desktop_handoff_invalid")

    # Commit consumption before checking current membership. A revoked account must
    # not be able to retry the same code after its membership is restored.
    await session.commit()
    with bypass_clan_filter():
        current = (await session.execute(
            select(ClanMembership, Clan.name, User.display_name)
            .join(Clan, Clan.id == ClanMembership.clan_id)
            .join(User, User.id == ClanMembership.user_id)
            .where(ClanMembership.user_id == row.user_id, ClanMembership.clan_id == row.clan_id)
            .limit(1)
        )).first()
    if current is None:
        raise UnauthorizedError(code="desktop_handoff_invalid")
    membership, clan_name, display_name = current
    current_scopes = scopes_for(membership.role, membership.extra_scopes, membership.revoked_scopes)
    if not membership.is_active or not has_scope(current_scopes, Scopes.STOCKPILES_ITEMS):
        raise UnauthorizedError(code="desktop_handoff_invalid")

    restricted_scopes = [scope for scope in ALL_PERMISSIONS if scope != Scopes.STOCKPILES_ITEMS]
    token = issue_access_token(
        user_id=row.user_id,
        clan_id=row.clan_id,
        role=ClanRole.GUEST,
        extra_scopes=[Scopes.STOCKPILES_ITEMS],
        revoked_scopes=restricted_scopes,
        display_name=display_name,
        ttl_minutes=DESKTOP_LIGHT_TOKEN_TTL_MIN,
        desktop_scan=True,
    )
    return DesktopHandoffToken(
        access_token=token,
        expires_in=DESKTOP_LIGHT_TOKEN_TTL_MIN * 60,
        clan_id=row.clan_id,
        clan_name=clan_name,
        display_name=display_name,
    )


# ---------------- режим разработчика -------------------------------------- #
def _require_site_admin(principal: Principal) -> None:
    if principal.subject_type != "user" or not is_site_admin(principal.user_id):
        raise PermissionDeniedError()


@router.get("/developer/clans", response_model=list[DeveloperClanRead],
            summary="Разработчик: все кланы сайта (для входа с правами командира)")
async def developer_clans(principal: CurrentPrincipal, session: DbDep) -> list[DeveloperClanRead]:
    _require_site_admin(principal)
    with bypass_clan_filter():
        counts = dict((await session.execute(
            select(ClanMembership.clan_id, func.count()).where(ClanMembership.is_active.is_(True)).group_by(ClanMembership.clan_id)
        )).all())
    clans = (await session.execute(select(Clan).where(Clan.is_active.is_(True)).order_by(Clan.name))).scalars().all()
    return [DeveloperClanRead(id=c.id, name=c.name, icon_url=c.icon_url, members=counts.get(c.id, 0),
                              discord_linked=bool(c.discord_guild_id))
            for c in clans if c.id != GUEST_CLAN_SENTINEL]


@router.post("/developer/enter", response_model=TokenResponse,
             summary="Разработчик: войти в клан с правами командира (роли, доступ, интеграции)")
async def developer_enter(payload: DeveloperEnter, response: Response, principal: CurrentPrincipal,
                          session: DbDep, translator: AuthTranslator) -> TokenResponse:
    _require_site_admin(principal)
    clan = await session.get(Clan, payload.clan_id)
    if clan is None or not clan.is_active:
        raise NotFoundError()
    name = principal.display_name or principal.user_id
    token = issue_access_token(user_id=principal.user_id, clan_id=clan.id, role=ClanRole.OWNER,
                               display_name=name, developer=True)
    log.warning("developer %s entered clan %s (%s)", principal.user_id, clan.id, clan.name)
    from app.services import audit

    await audit.record(clan.id, principal.model_copy(update={"developer": True}), "developer.enter")
    me = MeRead(subject_type="user", user_id=principal.user_id, clan_id=clan.id, role=ClanRole.OWNER,
                scopes=sorted(scopes_for(ClanRole.OWNER)), display_name=name, site_admin=True, developer=True)
    _set_session_cookie(response, token)
    return TokenResponse(access_token=token, expires_in=settings.ACCESS_TOKEN_TTL_MIN * 60, me=me,
                         message=translator.t("developer.entered", domain="auth", clan=clan.name))


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Выйти и отозвать текущую сессию",
    responses={204: {"description": "Cookie removed"}},
)
async def logout(request: Request, session: DbDep) -> Response:
    tokens = set()
    if cookie := request.cookies.get(settings.SESSION_COOKIE_NAME):
        tokens.add(cookie)
    scheme, _, bearer = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer" and bearer.strip():
        tokens.add(bearer.strip())

    valid_tokens = []
    for token in tokens:
        try:
            principal = decode_access_token(token)
        except UnauthorizedError:
            continue
        if principal.session_expires_at:
            valid_tokens.append({"token_hash": hash_access_token(token), "expires_at": principal.session_expires_at})

    if valid_tokens:
        await session.execute(delete(RevokedSession).where(RevokedSession.expires_at <= datetime.now(UTC)))
        await session.execute(insert(RevokedSession).values(valid_tokens).on_conflict_do_nothing())
        await session.commit()
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.delete_cookie(key=settings.SESSION_COOKIE_NAME, path="/", httponly=True,
                           secure=settings.COOKIE_SECURE, samesite=settings.COOKIE_SAMESITE)
    return response
