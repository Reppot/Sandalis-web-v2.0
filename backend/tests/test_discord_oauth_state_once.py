"""OAuth states bind to a browser and are consumed once across callbacks."""

from __future__ import annotations

import asyncio
import base64
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

from sqlalchemy import select

from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.models.discord_oauth_state import ConsumedDiscordOAuthState
from tests.conftest import run, seed_clan
from tests.test_discord_auth import client, discord_mock, enable_discord, seed_membership


API = "/api/v1"


def state_from_login(response) -> str:
    return parse_qs(urlsplit(response.headers["location"]).query)["state"][0]


def cookie_header(browser) -> str:
    return "; ".join(f"{name}={value}" for name, value in browser.cookies.items())


def test_parallel_callbacks_consume_one_state_once(db, monkeypatch):
    async def main() -> None:
        enable_discord(monkeypatch)
        await seed_clan("CLAN_A")
        await seed_membership("CLAN_A")
        with discord_mock() as discord:
            async with client(bind_oauth_state=False) as browser:
                login = await browser.get(f"{API}/auth/discord/login", params={"clan_id": "CLAN_A"})
                state = state_from_login(login)
                cookie = cookie_header(browser)
                callbacks = await asyncio.gather(*(
                    browser.get(
                        f"{API}/auth/discord/callback",
                        params={"code": f"code-{i}", "state": state, "response": "json"},
                        headers={"Cookie": cookie},
                    ) for i in range(2)
                ))
            assert sorted(response.status_code for response in callbacks) == [200, 401]
            assert len(discord.token.calls) == 1

    run(main())


def test_failed_exchange_still_consumes_state(db, monkeypatch):
    async def main() -> None:
        enable_discord(monkeypatch)
        async with client(bind_oauth_state=False) as browser:
            login = await browser.get(f"{API}/auth/discord/login")
            state = state_from_login(login)
            cookie = cookie_header(browser)
            with discord_mock(token_status=400):
                failed = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"code": "first", "state": state, "response": "json"},
                    headers={"Cookie": cookie},
                )
            assert failed.status_code == 502
            with discord_mock() as discord:
                replay = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"code": "second", "state": state, "response": "json"},
                    headers={"Cookie": cookie},
                )
                assert replay.status_code == 401
                assert replay.json()["error"]["code"] == "state_invalid"
                assert not discord.token.called

    run(main())


def test_unbound_callback_cannot_consume_a_legitimate_login(db, monkeypatch):
    async def main() -> None:
        enable_discord(monkeypatch)
        await seed_clan("CLAN_A")
        await seed_membership("CLAN_A")
        with discord_mock() as discord:
            async with client(bind_oauth_state=False) as browser:
                login = await browser.get(f"{API}/auth/discord/login", params={"clan_id": "CLAN_A"})
                state = state_from_login(login)
                bad = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"code": "wrong-browser", "state": state, "response": "json"},
                    headers={"Cookie": "sindaris_discord_oauth_state=wrong"},
                )
                assert bad.status_code == 401
                good = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"code": "legitimate", "state": state, "response": "json"},
                )
                assert good.status_code == 200
                assert len(discord.token.calls) == 1

    run(main())


def test_cancelling_one_tab_does_not_cancel_other_tab_or_desktop_redirect(db, monkeypatch):
    async def main() -> None:
        enable_discord(monkeypatch)
        await seed_clan("CLAN_A")
        await seed_membership("CLAN_A")
        with discord_mock() as discord:
            async with client(bind_oauth_state=False) as browser:
                first = await browser.get(f"{API}/auth/discord/login")
                first_state = state_from_login(first)
                second = await browser.get(
                    f"{API}/auth/discord/login",
                    params={"clan_id": "CLAN_A", "return_to": "/desktop-light/auth?flow=1"},
                )
                second_state = state_from_login(second)
                cookies_before_cancel = cookie_header(browser)
                cancelled = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"state": first_state, "error": "access_denied"},
                )
                assert cancelled.headers["location"] == f"{settings.FRONTEND_URL}?error=exchange_failed"
                second_callback = await browser.get(
                    f"{API}/auth/discord/callback", params={"code": "second", "state": second_state}
                )
                assert second_callback.headers["location"] == (
                    f"{settings.FRONTEND_URL}/desktop-light/auth?flow=1"
                )
                replay = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"code": "first", "state": first_state, "response": "json"},
                    headers={"Cookie": cookies_before_cancel},
                )
                assert replay.status_code == 401
                assert len(discord.token.calls) == 1

    run(main())


def test_setup_callback_is_single_use_and_preserves_desktop_destination(db, monkeypatch):
    async def main() -> None:
        enable_discord(monkeypatch)
        guild = {"id": "900000000000000001", "name": "My server", "owner": True}
        with discord_mock(guilds=[guild]) as discord:
            async with client(bind_oauth_state=False) as browser:
                login = await browser.get(
                    f"{API}/auth/discord/login",
                    params={"return_to": "/desktop-light/auth?flow=1"},
                )
                state = state_from_login(login)
                cookie = cookie_header(browser)
                callback = await browser.get(
                    f"{API}/auth/discord/callback", params={"code": "first", "state": state}
                )
                assert callback.headers["location"] == (
                    f"{settings.FRONTEND_URL}/desktop-light/auth?flow=1&setup=guild"
                )
                setup = await browser.get(f"{API}/auth/discord/setup")
                assert [item["id"] for item in setup.json()["guilds"]] == [guild["id"]]
                replay = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"code": "second", "state": state, "response": "json"},
                    headers={"Cookie": cookie},
                )
                assert replay.status_code == 401
                assert len(discord.token.calls) == 1

    run(main())


def test_consumed_marker_expires_after_state_and_removes_expired_markers(db, monkeypatch):
    async def main() -> None:
        enable_discord(monkeypatch)
        async with AsyncSessionLocal() as session:
            session.add(ConsumedDiscordOAuthState(
                nonce_hash="a" * 64, expires_at=datetime.now(UTC) - timedelta(seconds=1)
            ))
            await session.commit()
        with discord_mock(token_status=400):
            async with client(bind_oauth_state=False) as browser:
                login = await browser.get(f"{API}/auth/discord/login")
                state = state_from_login(login)
                payload = state.split(".", 1)[0]
                decoded = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
                callback = await browser.get(
                    f"{API}/auth/discord/callback",
                    params={"code": "first", "state": state, "response": "json"},
                )
                assert callback.status_code == 502
        async with AsyncSessionLocal() as session:
            rows = (await session.execute(select(ConsumedDiscordOAuthState))).scalars().all()
        assert len(rows) == 1
        assert rows[0].nonce_hash not in {"a" * 64, decoded["nonce"], state}
        assert len(rows[0].nonce_hash) == 64
        assert rows[0].expires_at == datetime.fromtimestamp(decoded["exp"] + 1, UTC)

    run(main())
