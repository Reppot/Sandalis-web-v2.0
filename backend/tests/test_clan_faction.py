"""Clan faction settings and site-wide catalog visibility."""
from __future__ import annotations

from httpx import ASGITransport, AsyncClient

from app.core.config import settings
from app.core.permissions import ClanRole
from app.core.security import issue_access_token
from app.main import app
from tests.conftest import bearer, run, seed_clan

API = "/api/v1"


def test_owner_can_set_clan_faction_and_catalog_hides_other_side(db, monkeypatch):
    async def main() -> None:
        await seed_clan("CLAN_A")
        await seed_clan("CLAN_B", "Bravo")
        from app.core.db import AsyncSessionLocal
        from app.models.catalog import CatalogItem
        from app.models.clan_settings import ClanSettings
        from app.core.tenancy import clan_scope
        from app.models.stockpile import Stockpile, StockpileItem

        async with AsyncSessionLocal() as session:
            session.add_all([
                CatalogItem(code="WardensOnly", name="Wardens", english_name="Wardens", category="vehicles", faction="warden", is_active=True),
                CatalogItem(code="ColonialsOnly", name="Colonials", english_name="Colonials", category="vehicles", faction="colonial", is_active=True),
                CatalogItem(code="NeutralItem", name="Neutral", english_name="Neutral", category="materials", faction="neutral", is_active=True),
            ])
            with clan_scope("CLAN_A"):
                session.add(ClanSettings(clan_id="CLAN_A", supply_pyramid={"configs": [
                    {"id": "warden-plan", "name": "Warden plan", "faction": "warden", "tiers": [{"title": "", "items": [{"code": "WardensOnly", "crates": 1}]}]},
                    {"id": "colonial-plan", "name": "Colonial plan", "faction": "colonial", "tiers": [{"title": "", "items": [{"code": "ColonialsOnly", "crates": 1}]}]},
                ]}))
            await session.commit()
            with clan_scope("CLAN_A"):
                stockpile = Stockpile(name="Shared name", region="Deadlands")
                session.add(stockpile)
                await session.flush()
                session.add_all([
                    StockpileItem(stockpile_id=stockpile.id, item_code="WardensOnly", quantity=4),
                    StockpileItem(stockpile_id=stockpile.id, item_code="ColonialsOnly", quantity=8),
                    StockpileItem(stockpile_id=stockpile.id, item_code="NeutralItem", quantity=2),
                ])
                await session.commit()
            stockpile_id = stockpile.id

        owner = bearer(role=ClanRole.OWNER)
        other_owner = bearer(clan_id="CLAN_B", role=ClanRole.OWNER)
        member = bearer(user_id="member", role=ClanRole.MEMBER)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            old_order = await c.post(f"{API}/orders", headers=owner, json={
                "title": "Colonial production order", "item_code": "ColonialsOnly", "quantity": 1,
            })
            assert old_order.status_code == 201, old_order.text
            old_report = await c.post(f"{API}/reports", headers=owner, json={
                "title": "Colonial supply report", "lines": [
                    {"name": "Colonials", "item_code": "ColonialsOnly", "quantity": 1},
                ],
            })
            assert old_report.status_code == 201, old_report.text

            saved = await c.put(f"{API}/clan/faction", headers=owner, json={"faction": "wardens"})
            assert saved.status_code == 200, saved.text
            assert saved.json()["faction"] == "wardens"
            enemy_order = await c.post(f"{API}/orders", headers=owner, json={
                "title": "Hidden colonial order", "item_code": "ColonialsOnly", "quantity": 1,
            })
            assert enemy_order.status_code == 404
            orders = await c.get(f"{API}/orders", headers=owner)
            assert old_order.json()["order"]["id"] not in {row["id"] for row in orders.json()["items"]}
            assert (await c.get(f"{API}/orders/{old_order.json()['order']['id']}", headers=owner)).status_code == 404
            reports = await c.get(f"{API}/reports", headers=owner)
            assert old_report.json()["report"]["id"] not in {row["id"] for row in reports.json()["items"]}
            assert (await c.get(f"{API}/reports/{old_report.json()['report']['id']}", headers=owner)).status_code == 404
            rejected_enemy_pyramid = await c.post(f"{API}/clan/pyramid/configs", headers=owner, json={
                "name": "Wrong faction", "faction": "colonial", "tiers": [
                    {"title": "", "items": [{"code": "ColonialsOnly", "crates": 1}]},
                ],
            })
            assert rejected_enemy_pyramid.status_code == 422, rejected_enemy_pyramid.text
            assert (await c.put(f"{API}/clan/faction", headers=member, json={"faction": "colonials"})).status_code == 403
            assert (await c.get(f"{API}/clan/faction", headers=other_owner)).json()["faction"] is None

            catalog = await c.get(f"{API}/items", headers=owner, params={"active_only": "true", "limit": 500})
            assert catalog.status_code == 200, catalog.text
            codes = {item["code"] for item in catalog.json()["items"]}
            assert codes == {"WardensOnly", "NeutralItem"}
            hidden = await c.get(f"{API}/items/ColonialsOnly", headers=owner)
            assert hidden.status_code == 404
            hidden_order = await c.post(f"{API}/reports", headers=owner, json={"title": "Hidden item", "lines": [
                {"name": "Colonials", "item_code": "ColonialsOnly", "quantity": 1},
            ]})
            assert hidden_order.status_code == 404
            stockpile = await c.get(f"{API}/stockpiles/{stockpile_id}", headers=owner)
            assert {item["item_code"] for item in stockpile.json()["items"]} == {"WardensOnly", "NeutralItem"}

            monkeypatch.setattr(settings, "FEEDBACK_ADMIN_IDS", "site-admin")
            site_admin = {"Authorization": f"Bearer {issue_access_token(user_id='site-admin', clan_id='CLAN_A', role=ClanRole.OWNER)}"}
            enabled = await c.put(f"{API}/content/faction-settings", headers=site_admin, json={"show_both_factions": True})
            assert enabled.status_code == 200, enabled.text
            all_items = await c.get(f"{API}/items", headers=owner, params={"active_only": "true", "limit": 500})
            assert {item["code"] for item in all_items.json()["items"]} == {"WardensOnly", "ColonialsOnly", "NeutralItem"}
            both_stockpile_items = await c.get(f"{API}/stockpiles/{stockpile_id}", headers=owner)
            assert {item["item_code"] for item in both_stockpile_items.json()["items"]} == {"WardensOnly", "ColonialsOnly", "NeutralItem"}
            all_pyramid = await c.get(f"{API}/clan/pyramid", headers=owner)
            assert {config["name"] for config in all_pyramid.json()["configs"]} == {"Warden plan", "Colonial plan"}
            assert (await c.get(f"{API}/orders/{old_order.json()['order']['id']}", headers=owner)).status_code == 200
            assert (await c.get(f"{API}/reports/{old_report.json()['report']['id']}", headers=owner)).status_code == 200

            await c.put(f"{API}/content/faction-settings", headers=site_admin, json={"show_both_factions": False})
            own_pyramid = await c.get(f"{API}/clan/pyramid", headers=owner)
            assert {config["name"] for config in own_pyramid.json()["configs"]} == {"Warden plan"}
            assert own_pyramid.json()["faction"] == "warden"
            assert all(item["code"] != "ColonialsOnly" for tier in own_pyramid.json()["tiers"] for item in tier["items"])

    run(main())
