"""E2E: выдача JWT (dev-token), /auth/me, redeem по пригласительному коду."""
from __future__ import annotations

from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.main import app
from app.core.permissions import ClanRole
from app.core.tenancy import bypass_clan_filter
from app.models.rbac import ClanMembership
from tests.conftest import bearer, run, seed_catalog_item, seed_clan

API = "/api/v1"


def client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")


def test_logout_revokes_only_the_current_session(db):
    async def main() -> None:
        async with client() as first, client() as second:
            data = {"user_id": "logout-user", "clan_id": "CLAN_A", "role": "member"}
            token1 = (await first.post(f"{API}/auth/dev-token", json=data)).json()["access_token"]
            token2 = (await second.post(f"{API}/auth/dev-token", json=data)).json()["access_token"]
            assert (await first.post(f"{API}/auth/logout")).status_code == 204
            assert (await first.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {token1}"})).status_code == 401
            assert (await second.get(f"{API}/auth/me")).status_code == 200
            assert (await second.post(f"{API}/auth/logout", headers={"Authorization": f"Bearer {token2}"})).status_code == 204
            assert (await second.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {token2}"})).status_code == 401

    run(main())


def test_guest_token_cannot_be_replayed_after_logout(db):
    async def main() -> None:
        async with client() as c:
            guest = await c.post(f"{API}/auth/guest")
            assert guest.status_code == 200
            auth = {"Authorization": f"Bearer {guest.json()['access_token']}"}
            assert (await c.get(f"{API}/auth/me", headers=auth)).status_code == 200
            assert (await c.post(f"{API}/auth/logout", headers=auth)).status_code == 204
            assert (await c.get(f"{API}/auth/me", headers=auth)).status_code == 401
            assert (await c.post(f"{API}/auth/logout", headers=auth)).status_code == 204
            assert (await c.post(f"{API}/auth/logout", headers={"Authorization": "Bearer invalid"})).status_code == 204

    run(main())


def test_private_api_responses_are_not_cacheable(db):
    async def main() -> None:
        await seed_clan()
        async with client() as c:
            response = await c.get(f"{API}/auth/me", headers=bearer())
            assert response.status_code == 200
            assert "no-store" in response.headers["cache-control"]
            vary = response.headers["vary"].lower()
            assert "authorization" in vary and "cookie" in vary
            error = await c.get(f"{API}/auth/me")
            assert error.status_code == 401 and "no-store" in error.headers["cache-control"]
            asset = await c.get(f"{API}/assets/ui/reports.svg")
            assert "public" in asset.headers["cache-control"]

    run(main())


def test_cookie_writes_reject_cross_origin_requests(db):
    async def main() -> None:
        async with client() as c:
            signed_in = await c.post(f"{API}/auth/dev-token", json={"user_id": "csrf", "clan_id": "CLAN_A"})
            token = signed_in.json()["access_token"]
            url = f"{API}/auth/me/locale"
            blocked = await c.put(url, json={"locale": "en"}, headers={"Origin": "https://evil.example"})
            assert blocked.status_code == 403
            same_site = await c.put(url, json={"locale": "en"}, headers={"Origin": settings.FRONTEND_URL})
            assert same_site.status_code == 200
            bearer_with_cookie = await c.put(url, json={"locale": "en"}, headers={
                "Origin": "https://evil.example", "Authorization": f"Bearer {token}",
            })
            assert bearer_with_cookie.status_code == 403
        async with client() as api:
            bearer_without_cookie = await api.put(url, json={"locale": "en"}, headers={
                "Origin": "https://evil.example", "Authorization": f"Bearer {token}",
            })
            assert bearer_without_cookie.status_code == 200

    run(main())


def test_clan_api_tokens_can_be_listed_and_revoked_only_by_their_clan(db):
    async def main() -> None:
        await seed_clan("CLAN_A")
        await seed_clan("CLAN_B")
        owner_a = bearer(user_id="owner-a", clan_id="CLAN_A", role=ClanRole.OWNER)
        owner_b = bearer(user_id="owner-b", clan_id="CLAN_B", role=ClanRole.OWNER)
        member = bearer(user_id="member", clan_id="CLAN_A", role=ClanRole.MEMBER)
        async with client() as c:
            issued = await c.post(f"{API}/auth/clan-token", headers=owner_a,
                                  json={"label": "bot", "role": "guest", "expires_in_hours": None})
            assert issued.status_code == 201, issued.text
            token = issued.json()
            assert (await c.get(f"{API}/auth/me", headers={"X-Clan-Token": token["raw_token"]})).status_code == 200
            listed = await c.get(f"{API}/auth/clan-token", headers=owner_a)
            assert listed.status_code == 200
            assert [item["id"] for item in listed.json()] == [token["id"]]
            assert "raw_token" not in listed.text and "token_hash" not in listed.text
            assert (await c.get(f"{API}/auth/clan-token", headers=member)).status_code == 403
            assert (await c.delete(f"{API}/auth/clan-token/{token['id']}", headers=owner_b)).status_code == 404
            assert (await c.delete(f"{API}/auth/clan-token/{token['id']}", headers=owner_a)).status_code == 204
            assert (await c.get(f"{API}/auth/me", headers={"X-Clan-Token": token["raw_token"]})).status_code == 401

    run(main())


def test_dev_token_and_me(db):
    async def main() -> None:
        await seed_catalog_item()
        async with client() as c:
            # ENV=local и DEV_AUTH_SECRET не задан -> dev-выдача разрешена
            r = await c.post(
                f"{API}/auth/dev-token",
                json={"user_id": "u-dev", "clan_id": "CLAN_DEV",
                      "role": "admin", "display_name": "Dev"},
                headers={"Accept-Language": "ru"},
            )
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["message"] == "Dev-токен выдан для u-dev."
            assert body["expires_in"] == 3600
            assert body["token_type"] == "bearer"
            token = body["access_token"]
            auth = {"Authorization": f"Bearer {token}"}

            me = await c.get(f"{API}/auth/me", headers=auth)
            assert me.status_code == 200
            m = me.json()
            assert m["user_id"] == "u-dev"
            assert m["clan_id"] == "CLAN_DEV"
            assert m["role"] == "admin"
            assert "reports:create" in m["scopes"]

            # upsert создал клан -> FK целостность, токен реально работает
            created = await c.post(
                f"{API}/orders",
                json={"title": "probe", "item_code": "rifle", "quantity": 1},
                headers=auth,
            )
            assert created.status_code == 201, created.text

            # повторная выдача не понижает существующую роль membership
            again = await c.post(
                f"{API}/auth/dev-token",
                json={"user_id": "u-dev", "clan_id": "CLAN_DEV", "role": "guest"},
            )
            assert again.json()["me"]["role"] == "admin"
            # dev-token ставит и session-cookie (веб-клиент живёт на ней)
            assert f"{settings.SESSION_COOKIE_NAME}=" in again.headers["set-cookie"]

            c.cookies.clear()      # дальше — запросы без какой-либо авторизации
            no = await c.get(f"{API}/auth/me", headers={"Accept-Language": "cs"})
            assert no.status_code == 401
            assert no.json()["error"]["message"] == "Je vyžadováno přihlášení do klanu."

            bad = await c.get(f"{API}/auth/me",
                              headers={"Authorization": "Bearer garbage"})
            assert bad.status_code == 401

    run(main())


def test_redeem_code_endpoint_removed(db):
    """Вход по коду без Discord удалён: клиент мог назвать чужой user_id."""
    async def main() -> None:
        async with client() as c:
            r = await c.post(
                f"{API}/auth/redeem-code",
                json={"code": "INV-AAAA2222", "user_id": "x", "display_name": "X"},
            )
            assert r.status_code in (404, 405)

    run(main())


def test_locale_preference_roundtrip(db):
    async def main() -> None:
        async with client() as c:
            r = await c.post(f"{API}/auth/dev-token", json={"user_id": "u-loc", "clan_id": "CLAN_L"})
            auth = {"Authorization": f"Bearer {r.json()['access_token']}"}
            # стартовый язык — язык запроса при регистрации (здесь DEFAULT_LOCALE)
            assert (await c.get(f"{API}/auth/me", headers=auth)).json()["locale"] == settings.DEFAULT_LOCALE

            saved = await c.put(f"{API}/auth/me/locale", json={"locale": "cs-CZ"}, headers=auth)
            assert saved.status_code == 200, saved.text
            assert saved.json()["locale"] == "cs"
            assert (await c.get(f"{API}/auth/me", headers=auth)).json()["locale"] == "cs"

            bad = await c.put(f"{API}/auth/me/locale", json={"locale": "ja"}, headers=auth)
            assert bad.status_code == 422

    run(main())


def test_live_membership_revokes_removed_access(db, monkeypatch):
    async def main() -> None:
        monkeypatch.setattr(settings, "AUTH_MEMBERSHIP_CHECK", True)
        async with client() as c:
            issued = await c.post(f"{API}/auth/dev-token", json={
                "user_id": "u-live-access", "clan_id": "CLAN_LIVE", "role": "admin",
            })
            assert issued.status_code == 200, issued.text
            auth = {"Authorization": f"Bearer {issued.json()['access_token']}"}
            assert (await c.get(f"{API}/auth/me", headers=auth)).json()["role"] == "admin"

            async with AsyncSessionLocal() as s:
                with bypass_clan_filter():
                    membership = (await s.execute(select(ClanMembership).where(
                        ClanMembership.clan_id == "CLAN_LIVE",
                        ClanMembership.user_id == "u-live-access",
                    ))).scalar_one()
                    membership.role = ClanRole.GUEST
                    membership.extra_scopes = []
                    membership.revoked_scopes = []
                    await s.commit()

            current = await c.get(f"{API}/auth/me", headers=auth)
            assert current.status_code == 200, current.text
            assert current.json()["role"] == "guest"
            assert "reports:create" not in current.json()["scopes"]

            async with AsyncSessionLocal() as s:
                with bypass_clan_filter():
                    membership = (await s.execute(select(ClanMembership).where(
                        ClanMembership.clan_id == "CLAN_LIVE",
                        ClanMembership.user_id == "u-live-access",
                    ))).scalar_one()
                    membership.is_active = False
                    await s.commit()

            revoked = await c.get(f"{API}/auth/me", headers=auth)
            assert revoked.status_code == 401, revoked.text

    run(main())
