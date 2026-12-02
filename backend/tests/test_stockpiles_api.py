"""E2E: склады и позиции — CRUD, изоляция кланов, RBAC, локализация."""
from __future__ import annotations

from httpx import ASGITransport, AsyncClient

from app.core.permissions import ClanRole
from app.main import app
from tests.conftest import bearer, run, seed_catalog_item, seed_clan

API = "/api/v1"


def client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")


def test_stockpile_crud_items_tenancy_rbac(db):
    async def main() -> None:
        await seed_clan("CLAN_A")
        await seed_clan("CLAN_B", "Bravo")
        await seed_catalog_item()
        admin_a = bearer(clan_id="CLAN_A")
        admin_b = bearer(clan_id="CLAN_B")
        ru = {**admin_a, "Accept-Language": "ru"}

        async with client() as c:
            # --- create -----------------------------------------------------
            r = await c.post(f"{API}/stockpiles",
                             json={"name": "Main", "region": "Deadlands"}, headers=ru)
            assert r.status_code == 201, r.text
            created = r.json()
            assert created["message"] == "Склад «Main» создан."
            sid = created["stockpile"]["id"]
            assert "clan_id" not in created["stockpile"]

            # одинаковые игровые названия допустимы в разных гексах
            same_name = await c.post(f"{API}/stockpiles",
                                     json={"name": "Main", "region": "Callahan's Passage"}, headers=ru)
            assert same_name.status_code == 201, same_name.text
            second_id = same_name.json()["stockpile"]["id"]
            assert second_id != sid

            # --- items -------------------------------------------------------
            up = await c.post(f"{API}/stockpiles/{sid}/items",
                              json={"item_code": "rifle", "quantity": 5},
                              headers={**admin_a, "Accept-Language": "cs"})
            assert up.status_code == 201, up.text
            assert up.json()["message"] == "„rifle“: 5 ks."

            patch = await c.patch(f"{API}/stockpiles/{sid}/items/rifle",
                                  json={"quantity": 3}, headers=admin_a)
            assert patch.json()["item"]["quantity"] == 3

            detail = await c.get(f"{API}/stockpiles/{sid}", headers=admin_a)
            d = detail.json()
            assert d["items_count"] == 1 and d["total_quantity"] == 3
            assert d["items"][0]["item_code"] == "rifle"

            listed = await c.get(f"{API}/stockpiles", headers=admin_a)
            assert listed.json()["total"] == 2
            assert next(item for item in listed.json()["items"] if item["id"] == sid)["total_quantity"] == 3

            # неизвестный предмет каталога -> 404 домена catalog (ru)
            nope = await c.post(f"{API}/stockpiles/{sid}/items",
                                json={"item_code": "nope", "quantity": 1}, headers=ru)
            assert nope.status_code == 404
            assert nope.json()["error"]["message"] == \
                "Предмет с кодом nope не найден в каталоге."

            # удаление позиции и её повторное удаление -> 404 (cs)
            assert (await c.delete(f"{API}/stockpiles/{sid}/items/rifle",
                                   headers=admin_a)).status_code == 204
            gone = await c.delete(f"{API}/stockpiles/{sid}/items/rifle",
                                  headers={**admin_a, "Accept-Language": "cs"})
            assert gone.status_code == 404
            assert gone.json()["error"]["message"] == "Ve skladu není „rifle“."

            # --- изоляция: клан B не видит и не может трогать склад A --------
            assert (await c.get(f"{API}/stockpiles", headers=admin_b)).json()["total"] == 0
            for method in ("get", "patch", "delete"):
                resp = await getattr(c, method)(
                    f"{API}/stockpiles/{sid}",
                    headers={**admin_b, "Accept-Language": "ru"},
                    **({"json": {"name": "hijack"}} if method == "patch" else {}),
                )
                assert resp.status_code == 404, method
                assert resp.json()["error"]["message"] == "Склад не найден в вашем клане."

            # --- RBAC: guest не пишет, member пишет ---------------------------
            g = await c.post(f"{API}/stockpiles",
                             json={"name": "G", "region": "R"},
                             headers=bearer(role=ClanRole.GUEST))
            assert g.status_code == 403
            m = await c.post(f"{API}/stockpiles",
                             json={"name": "Second", "region": "R"},
                             headers=bearer(role=ClanRole.MEMBER))
            assert m.status_code == 201   # у MEMBER есть stockpiles:write

            # --- delete -------------------------------------------------------
            assert (await c.delete(f"{API}/stockpiles/{sid}",
                                   headers=admin_a)).status_code == 204
            assert (await c.get(f"{API}/stockpiles/{sid}",
                                headers=admin_a)).status_code == 404
            assert (await c.get(f"{API}/stockpiles/{second_id}", headers=admin_a)).status_code == 200

    run(main())


def test_replace_contents_keeps_crates_and_loose_apart(db):
    """Сканер: «Dunne Transport (Ящик),17» и «Dunne Transport,1» — разные строки склада."""
    async def main() -> None:
        await seed_clan("CLAN_A")
        await seed_catalog_item("TruckW", category="vehicles", english_name="Dunne Transport")
        admin = bearer(clan_id="CLAN_A")
        async with client() as c:
            sid = (await c.post(f"{API}/stockpiles", json={"name": "Port", "region": "Tine"},
                                headers=admin)).json()["stockpile"]["id"]
            r = await c.put(f"{API}/stockpiles/{sid}/items", headers=admin, json={"source": "txt", "items": [
                {"item_code": "TruckW", "quantity": 17, "unit": "crate"},
                {"item_code": "TruckW", "quantity": 1, "unit": "unit"},
                {"item_code": "TruckW", "quantity": 7, "unit": "unit"},
            ]})
            assert r.status_code == 200, r.text
            [item] = r.json()["stockpile"]["items"]
            assert (item["quantity"], item["loose_quantity"]) == (17, 8)

    run(main())



def test_contents_batch(db):
    """Содержимое нескольких складов одним запросом; чужие и битые id игнорируются."""
    from tests.conftest import bearer, seed_clan, run as _run
    from httpx import ASGITransport, AsyncClient
    from app.main import app as _app

    async def main() -> None:
        await seed_clan("CLAN_A")
        await seed_clan("CLAN_B")
        h, other = bearer(), bearer(clan_id="CLAN_B")
        async with AsyncClient(transport=ASGITransport(app=_app), base_url="http://test") as c:
            a = (await c.post("/api/v1/stockpiles", headers=h, json={"name": "A", "region": "Onyx"})).json()["stockpile"]
            b = (await c.post("/api/v1/stockpiles", headers=h, json={"name": "B", "region": "Onyx"})).json()["stockpile"]
            foreign = (await c.post("/api/v1/stockpiles", headers=other, json={"name": "X", "region": "Onyx"})).json()["stockpile"]
            r = await c.get("/api/v1/stockpiles/contents", headers=h, params={"ids": f"{a['id']},{b['id']},bad,{foreign['id']}"})
            assert r.status_code == 200, r.text
            body = r.json()
            assert body[a["id"]] == [] and body[b["id"]] == [] and body.get(foreign["id"]) == []

    _run(main())
