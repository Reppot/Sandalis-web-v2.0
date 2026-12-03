"""War API outage tests using only an in-memory HTTP transport (no database)."""
from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.services import war_api, war_map


class WarAPI:
    def __init__(self) -> None:
        self.offline: set[str] = set()
        self.malformed: set[str] = set()
        self.empty: set[str] = set()
        self.not_modified: set[str] = set()
        self.calls: dict[str, int] = {}
        self.war_number = 141
        self.team: str | None = None
        self.winner = "NONE"
        self.maps = ["DeadLandsHex", "LochMorHex"]
        self.transport = httpx.MockTransport(self.respond)

    def respond(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/worldconquest")
        self.calls[path] = self.calls.get(path, 0) + 1
        if path in self.offline:
            return httpx.Response(503)
        if path in self.malformed:
            return httpx.Response(200, json=[])
        if path in self.empty:
            return httpx.Response(200, json={})
        if path in self.not_modified and request.headers.get("if-none-match") == '"v1"':
            return httpx.Response(304)
        if path == "/war":
            return httpx.Response(200, json={"warNumber": self.war_number, "winner": self.winner}, headers={"ETag": '"v1"'})
        if path == "/maps":
            return httpx.Response(200, json=self.maps)
        if path.endswith("/static"):
            return httpx.Response(200, json={"mapTextItems": [
                {"text": "Town", "x": 0.4, "y": 0.5, "mapMarkerType": "Major"},
            ]})
        if path.endswith("/dynamic/public"):
            return httpx.Response(200, json={"mapItems": [
                {"teamId": self.team or ("COLONIALS" if "LochMorHex" in path else "WARDENS"), "iconType": 56, "x": 0.4, "y": 0.5, "flags": 1},
            ]})
        raise AssertionError(f"Unexpected War API path: {path}")

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=self.transport)


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> WarAPI:
    war_api.reset_cache()
    war_map.reset_snapshot()
    fake = WarAPI()
    monkeypatch.setattr(war_api, "get_http_client", fake.client)
    monkeypatch.setattr(war_map, "get_http_client", fake.client)
    yield fake
    war_api.reset_cache()
    war_map.reset_snapshot()


@pytest.mark.parametrize("method,snapshot", [
    ("world_map", "_snap"), ("world_map_overview", "_overview_snap"),
])
def test_cold_start_retries_after_outage_without_waiting_a_day(api: WarAPI, method: str, snapshot: str) -> None:
    async def scenario() -> None:
        api.offline.add("/war")
        offline = await getattr(war_map, method)()
        assert offline["availability"] == "offline"
        assert offline["phase"] == "unknown"
        assert offline["war_number"] is None
        assert all(not region["items"] and not region["labels"] for region in offline["regions"])

        api.offline.clear()
        getattr(war_map, snapshot).failed -= war_map.RETRY_AFTER + 1
        war_api._cache.entries["/war"].failed_at -= war_api.FAILURE_RETRY + 1
        recovered = await getattr(war_map, method)()
        assert recovered["availability"] == "live"
        assert recovered["war_number"] == 141
        assert len(recovered["regions"]) == 2

    asyncio.run(scenario())


def test_warm_snapshot_survives_partial_http_failure_with_original_timestamp(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map()
        assert len(original["regions"]) == 2
        failing_path = "/maps/LochMorHex/dynamic/public"
        api.offline.add(failing_path)
        war_api._cache.entries[failing_path].fetched -= war_api.DYNAMIC_TTL + 1
        war_map._snap.built -= war_map.SNAPSHOT_TTL + 1

        stale = await war_map.world_map()
        assert stale["availability"] == "stale"
        assert stale["updated_at"] == original["updated_at"]
        assert stale["regions"] == original["regions"]

    asyncio.run(scenario())


def test_selected_region_reuses_cached_buildings_on_http_failure(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_regions(["DeadLandsHex"])
        assert original["regions"][0]["items"][0]["team"] == "wardens"
        path = "/maps/DeadLandsHex/dynamic/public"
        api.offline.add(path)
        war_api._cache.entries[path].fetched -= war_api.DYNAMIC_TTL + 1

        stale = await war_map.world_map_regions(["DeadLandsHex"])
        assert stale["availability"] == "stale"
        assert stale["regions"][0]["items"] == original["regions"][0]["items"]
        assert stale["updated_at"] <= original["updated_at"]
        again = await war_map.world_map_regions(["DeadLandsHex"])
        assert again["next_update_at"] == stale["next_update_at"]

    asyncio.run(scenario())


def test_regions_keep_cached_towns_on_http_failure_and_report_freshness(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_api.world_regions()
        path = "/maps/DeadLandsHex/dynamic/public"
        api.offline.add(path)
        war_api._cache.entries[path].fetched -= war_api.DYNAMIC_TTL + 1

        stale = await war_api.world_regions()
        assert stale["availability"] == "stale"
        assert stale["updated_at"] <= original["updated_at"]
        assert stale["regions"] == original["regions"]

        api.offline.clear()
        war_api._cache.entries[path].failed_at -= war_api.FAILURE_RETRY + 1
        recovered = await war_api.world_regions()
        assert recovered["availability"] == "live"

    asyncio.run(scenario())


def test_frontline_reports_when_its_snapshot_is_stale(api: WarAPI) -> None:
    from app.api.v1.world import read_frontline

    async def scenario() -> None:
        original = await read_frontline()
        assert original.points
        path = "/maps/DeadLandsHex/dynamic/public"
        api.offline.add(path)
        war_api._cache.entries[path].fetched -= war_api.DYNAMIC_TTL + 1
        war_map._snap.built -= war_map.SNAPSHOT_TTL + 1

        stale = await read_frontline()
        assert stale.points == original.points
        assert stale.availability == "stale"
        assert stale.updated_at == original.updated_at

    asyncio.run(scenario())


def test_invalid_war_response_cannot_destroy_a_previous_snapshot(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map()
        api.malformed.add("/war")
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        war_map._snap.built -= war_map.SNAPSHOT_TTL + 1

        stale = await war_map.world_map()
        assert stale["availability"] == "stale"
        assert stale["updated_at"] == original["updated_at"]
        assert stale["regions"] == original["regions"]

    asyncio.run(scenario())


def test_incomplete_cold_map_uses_local_geometry_without_inventing_markers(api: WarAPI) -> None:
    async def scenario() -> None:
        api.offline.add("/maps/LochMorHex/static")
        offline = await war_map.world_map_overview()
        assert offline["availability"] == "offline"
        assert offline["war_number"] is None
        assert {region["slug"] for region in offline["regions"]} >= {"deadlands", "lochmor"}
        assert all(not region["items"] and not region["labels"] for region in offline["regions"])

    asyncio.run(scenario())


def test_not_modified_response_refreshes_confirmation_time(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_api.world_regions()
        entry = war_api._cache.entries["/war"]
        entry.checked_at = datetime(2020, 1, 1, tzinfo=UTC)
        entry.fetched -= war_api.MAPS_TTL + 1
        api.not_modified.add("/war")

        result = await war_api.world_regions()
        assert result["war"] == original["war"]
        assert result["availability"] == "live"
        assert datetime.fromisoformat(result["updated_at"]).year > 2020

    asyncio.run(scenario())


def test_regions_route_exposes_staleness_without_changing_cold_outage_contract(api: WarAPI) -> None:
    from app.api.v1.world import read_regions
    from app.core.errors import AppError

    async def scenario() -> None:
        api.offline.add("/war")
        with pytest.raises(AppError) as error:
            await read_regions()
        assert error.value.status_code == 502
        assert error.value.code == "war_api_unavailable"

        api.offline.clear()
        war_api._cache.entries["/war"].failed_at -= war_api.FAILURE_RETRY + 1
        original = await read_regions()
        api.offline.add("/war")
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        stale = await read_regions()
        assert stale.availability == "stale"
        assert stale.updated_at == original.updated_at
        assert stale.regions == original.regions

    asyncio.run(scenario())


def test_cached_failure_is_not_retried_for_every_regions_request(api: WarAPI) -> None:
    async def scenario() -> None:
        await war_api.world_regions()
        path = "/maps/DeadLandsHex/dynamic/public"
        api.offline.add(path)
        war_api._cache.entries[path].fetched -= war_api.DYNAMIC_TTL + 1

        first = await war_api.world_regions()
        second = await war_api.world_regions()
        assert first["availability"] == second["availability"] == "stale"
        assert api.calls[path] == 2  # initial success and one failed refresh

    asyncio.run(scenario())


def test_one_failed_hex_does_not_wait_for_other_hung_requests(api: WarAPI) -> None:
    async def scenario() -> None:
        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/DeadLandsHex/static"):
                await asyncio.Event().wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        api.offline.add("/maps/LochMorHex/static")
        result = await asyncio.wait_for(war_map.world_map_overview(), timeout=1)
        assert result["availability"] == "offline"
        assert {region["slug"] for region in result["regions"]} >= {"deadlands", "lochmor"}

    asyncio.run(scenario())


def test_new_war_does_not_relabel_old_buildings_when_refresh_fails(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map()
        api.war_number = 142
        api.offline.add("/maps/DeadLandsHex/dynamic/public")
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142

        stale = await war_map.world_map()
        assert stale["availability"] == "stale"
        assert stale["war_number"] == 141
        assert stale["regions"] == original["regions"]

    asyncio.run(scenario())


def test_new_war_with_missing_region_does_not_return_incomplete_victory_totals(api: WarAPI) -> None:
    async def scenario() -> None:
        await war_api.world_regions()
        api.war_number = 142
        api.offline.add("/maps/DeadLandsHex/dynamic/public")
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1

        with pytest.raises(ValueError):
            await war_api.world_regions()

    asyncio.run(scenario())


@pytest.mark.parametrize("method", ["world_map", "world_map_overview"])
def test_known_new_war_refreshes_an_unexpired_map_snapshot(api: WarAPI, method: str) -> None:
    async def scenario() -> None:
        assert (await getattr(war_map, method)())["war_number"] == 141
        api.war_number = 142
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142

        updated = await getattr(war_map, method)()
        assert updated["war_number"] == 142
        assert updated["availability"] == "live"

    asyncio.run(scenario())


@pytest.mark.parametrize("method", ["world_map", "world_map_overview"])
def test_snapshot_rechecks_war_before_using_newer_region_data(api: WarAPI, method: str) -> None:
    async def scenario() -> None:
        assert (await getattr(war_map, method)())["war_number"] == 141
        api.war_number = 142
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1

        updated = await getattr(war_map, method)()
        assert updated["war_number"] == 142
        assert updated["availability"] == "live"

    asyncio.run(scenario())


def test_stale_war_metadata_never_relabels_newer_regional_ownership(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_api.world_regions()
        api.offline.add("/war")
        api.team = "COLONIALS"
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        for key in ("DeadLandsHex", "LochMorHex"):
            war_api._cache.entries[f"/maps/{key}/dynamic/public"].fetched -= war_api.DYNAMIC_TTL + 1

        stale = await war_api.world_regions()
        assert stale["availability"] == "stale"
        assert stale["war"]["number"] == 141
        assert stale["regions"] == original["regions"]

    asyncio.run(scenario())


@pytest.mark.parametrize("method", ["world_map", "world_map_overview"])
def test_snapshot_hides_buildings_when_war_enters_resistance(api: WarAPI, method: str) -> None:
    async def scenario() -> None:
        assert (await getattr(war_map, method)())["phase"] == "conquest"
        api.winner = "WARDENS"
        api.offline.add("/maps/DeadLandsHex/dynamic/public")
        dynamic_entry = war_api._cache.entries.get("/maps/DeadLandsHex/dynamic/public")
        if dynamic_entry is not None:
            dynamic_entry.fetched -= war_api.DYNAMIC_TTL + 1
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1

        updated = await getattr(war_map, method)()
        assert updated["phase"] == "resistance"
        assert updated["winner"] == "wardens"
        assert all(not region["items"] for region in updated["regions"])

    asyncio.run(scenario())


def test_stale_snapshot_hides_structures_after_resistance_is_confirmed(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map()
        assert any(region["items"] for region in original["regions"])
        api.winner = "WARDENS"
        api.offline.add("/maps/DeadLandsHex/static")
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        war_api._cache.entries["/maps/DeadLandsHex/static"].fetched -= war_api.STATIC_TTL + 1

        stale = await war_map.world_map()
        assert stale["availability"] == "stale"
        assert stale["phase"] == "resistance"
        assert stale["winner"] == "wardens"
        assert all(not region["items"] for region in stale["regions"])

    asyncio.run(scenario())


@pytest.mark.parametrize("path,method,snapshot,ttl", [
    ("/war", "world_map_overview", "_overview_snap", war_api.MAPS_TTL),
    ("/maps/DeadLandsHex/dynamic/public", "world_map", "_snap", war_api.DYNAMIC_TTL),
])
def test_empty_api_object_does_not_replace_a_valid_snapshot(
    api: WarAPI, path: str, method: str, snapshot: str, ttl: int,
) -> None:
    async def scenario() -> None:
        original = await getattr(war_map, method)()
        api.empty.add(path)
        war_api._cache.entries[path].fetched -= ttl + 1
        getattr(war_map, snapshot).built -= war_map.SNAPSHOT_TTL + 1

        stale = await getattr(war_map, method)()
        assert stale["availability"] == "stale"
        assert stale["war_number"] == original["war_number"]
        assert stale["updated_at"] == original["updated_at"]
        assert stale["regions"] == original["regions"]

    asyncio.run(scenario())


@pytest.mark.parametrize("path,method", [
    ("/war", "world_map_overview"),
    ("/maps/DeadLandsHex/dynamic/public", "world_map"),
])
def test_empty_api_object_on_cold_start_uses_offline_map(api: WarAPI, path: str, method: str) -> None:
    async def scenario() -> None:
        api.empty.add(path)
        offline = await getattr(war_map, method)()
        assert offline["availability"] == "offline"
        assert offline["war_number"] is None
        assert all(not region["items"] for region in offline["regions"])

    asyncio.run(scenario())


def test_region_details_never_mix_a_new_war_with_an_old_overview(api: WarAPI) -> None:
    async def scenario() -> None:
        overview = await war_map.world_map_overview()
        assert overview["war_number"] == 141
        started = asyncio.Event()
        resume = asyncio.Event()

        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/DeadLandsHex/dynamic/public") and not started.is_set():
                started.set()
                await resume.wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        pending = asyncio.create_task(war_map.world_map_regions(["DeadLandsHex"]))
        await asyncio.wait_for(started.wait(), timeout=1)
        api.war_number = 142
        api.team = "COLONIALS"
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142
        async with api.client() as client:
            await war_api._get(client, "/maps/DeadLandsHex/dynamic/public", war_api.DYNAMIC_TTL)
        resume.set()

        result = await asyncio.wait_for(pending, timeout=1)
        assert result["war_number"] == 141
        assert result["availability"] == "stale"
        assert result["regions"][0]["items"] == []
        recovered = await war_map.world_map_regions(["DeadLandsHex"])
        assert recovered["war_number"] == 142
        assert recovered["availability"] == "live"
        assert recovered["regions"][0]["items"][0]["team"] == "colonials"

    asyncio.run(scenario())


def test_stale_overview_keeps_previously_loaded_region_buildings(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_regions(["DeadLandsHex"])
        assert original["regions"][0]["items"]
        api.offline.add("/war")
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1

        stale = await war_map.world_map_regions(["DeadLandsHex"])
        assert stale["availability"] == "stale"
        assert stale["war_number"] == original["war_number"]
        assert stale["regions"][0]["items"] == original["regions"][0]["items"]

    asyncio.run(scenario())


def test_stale_old_overview_never_uses_cached_buildings_of_new_war(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_regions(["DeadLandsHex"])
        assert original["war_number"] == 141
        api.war_number = 142
        api.team = "COLONIALS"
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142
        async with api.client() as client:
            await war_api._get(client, "/maps/DeadLandsHex/dynamic/public", war_api.DYNAMIC_TTL)
        api.offline.add("/maps/DeadLandsHex/static")
        war_api._cache.entries["/maps/DeadLandsHex/static"].fetched -= war_api.STATIC_TTL + 1

        stale = await war_map.world_map_regions(["DeadLandsHex"])
        assert stale["war_number"] == 141
        assert stale["availability"] == "stale"
        assert stale["regions"][0]["items"] == []

    asyncio.run(scenario())


def test_region_details_use_one_shared_timeout_and_reuse_known_cache(api: WarAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_regions(["DeadLandsHex"])
        path = "/maps/DeadLandsHex/dynamic/public"
        war_api._cache.entries[path].fetched -= war_api.DYNAMIC_TTL + 1

        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/dynamic/public"):
                await asyncio.Event().wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        monkeypatch.setattr(war_map, "DETAILS_TIMEOUT", 0.05, raising=False)
        result = await asyncio.wait_for(
            war_map.world_map_regions(["DeadLandsHex", "LochMorHex"]), timeout=1,
        )
        assert result["availability"] == "stale"
        regions = {region["key"]: region for region in result["regions"]}
        assert regions["DeadLandsHex"]["items"] == original["regions"][0]["items"]
        assert regions["LochMorHex"]["items"] == []

    asyncio.run(scenario())


@pytest.mark.parametrize("method,path", [
    ("world_map", "/DeadLandsHex/dynamic/public"),
    ("world_map_overview", "/DeadLandsHex/static"),
    ("world_regions", "/DeadLandsHex/dynamic/public"),
])
def test_war_change_during_snapshot_build_never_returns_mixed_live_data(api: WarAPI, method: str, path: str) -> None:
    async def scenario() -> None:
        started = asyncio.Event()
        resume = asyncio.Event()

        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith(path):
                started.set()
                await resume.wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        build = war_api.world_regions if method == "world_regions" else getattr(war_map, method)
        pending = asyncio.create_task(build())
        await asyncio.wait_for(started.wait(), timeout=1)
        api.war_number = 142
        api.team = "COLONIALS"
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142
        resume.set()

        if method == "world_regions":
            with pytest.raises(ValueError):
                await asyncio.wait_for(pending, timeout=1)
        else:
            result = await asyncio.wait_for(pending, timeout=1)
            assert result["availability"] == "offline"
            assert result["war_number"] is None
            assert all(not region["items"] for region in result["regions"])

    asyncio.run(scenario())


def test_valid_empty_map_items_are_not_treated_as_an_outage(api: WarAPI) -> None:
    async def scenario() -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/dynamic/public"):
                return httpx.Response(200, json={"mapItems": []})
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        result = await war_map.world_map()
        assert result["availability"] == "live"
        assert result["war_number"] == 141
        assert all(not region["items"] for region in result["regions"])

    asyncio.run(scenario())


@pytest.mark.parametrize("war", [
    {"warNumber": 141},
    {"winner": "NONE"},
    {"warNumber": True, "winner": "NONE"},
    {"warNumber": 141, "winner": []},
    {"warNumber": 141, "winner": "UNKNOWN"},
])
def test_incomplete_or_invalid_war_cannot_be_reported_as_live(api: WarAPI, war: dict) -> None:
    async def scenario() -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/war"):
                return httpx.Response(200, json=war)
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        result = await war_map.world_map_overview()
        assert result["availability"] == "offline"
        assert result["war_number"] is None

    asyncio.run(scenario())


def test_missing_region_data_does_not_postpone_the_scheduled_retry(api: WarAPI) -> None:
    async def scenario() -> None:
        api.offline.add("/maps/DeadLandsHex/dynamic/public")
        first = await war_map.world_map_regions(["DeadLandsHex"])
        entry = war_api._cache.entries["/maps/DeadLandsHex/dynamic/public"]
        entry.failed_at -= 100
        entry.retry_at -= timedelta(seconds=100)
        scheduled = entry.retry_at.isoformat()
        second = await war_map.world_map_regions(["DeadLandsHex"])
        assert first["availability"] == second["availability"] == "stale"
        assert second["next_update_at"] == scheduled

    asyncio.run(scenario())


def test_region_request_budget_also_bounds_hung_overview_loading(api: WarAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/static"):
                await asyncio.Event().wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        monkeypatch.setattr(war_map, "DETAILS_TIMEOUT", 0.05, raising=False)
        result = await asyncio.wait_for(war_map.world_map_regions(["DeadLandsHex"]), timeout=1)
        assert result["availability"] == "offline"
        assert result["regions"][0]["slug"] == "deadlands"
        assert result["regions"][0]["items"] == []

    asyncio.run(scenario())


def test_hung_overview_reuses_previous_region_and_can_recover(api: WarAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_regions(["DeadLandsHex"])
        war_map._overview_snap.built -= war_map.SNAPSHOT_TTL + 1
        war_api._cache.entries["/maps/DeadLandsHex/static"].fetched -= war_api.STATIC_TTL + 1

        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/DeadLandsHex/static"):
                await asyncio.Event().wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        monkeypatch.setattr(war_map, "DETAILS_TIMEOUT", 0.05, raising=False)
        stale = await asyncio.wait_for(war_map.world_map_regions(["DeadLandsHex"]), timeout=1)
        assert stale["availability"] == "stale"
        assert stale["regions"][0]["items"] == original["regions"][0]["items"]

        api.transport = httpx.MockTransport(api.respond)
        recovered = await war_map.world_map_regions(["DeadLandsHex"])
        assert recovered["availability"] == "live"
        assert recovered["regions"][0]["items"] == original["regions"][0]["items"]

    asyncio.run(scenario())


@pytest.mark.parametrize("transition", ["new_war", "resistance"])
def test_war_change_after_overview_finishes_never_mixes_region_data(
    api: WarAPI, monkeypatch: pytest.MonkeyPatch, transition: str,
) -> None:
    async def scenario() -> None:
        assert (await war_map.world_map_overview())["war_number"] == 141
        finished_overview = asyncio.Event()
        resume = asyncio.Event()
        original_wait_for = asyncio.wait_for

        async def hold_after_overview(awaitable, timeout):
            result = await original_wait_for(awaitable, timeout=timeout)
            finished_overview.set()
            await resume.wait()
            return result

        monkeypatch.setattr(war_map.asyncio, "wait_for", hold_after_overview)
        pending = asyncio.create_task(war_map.world_map_regions(["DeadLandsHex"]))
        await original_wait_for(finished_overview.wait(), timeout=1)
        if transition == "new_war":
            api.war_number = 142
        else:
            api.winner = "WARDENS"
        api.team = "COLONIALS"
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == api.war_number
        async with api.client() as client:
            await war_api._get(client, "/maps/DeadLandsHex/dynamic/public", war_api.DYNAMIC_TTL)
        resume.set()

        result = await original_wait_for(pending, timeout=1)
        assert result["availability"] == "stale"
        assert result["regions"][0]["items"] == []

    asyncio.run(scenario())


@pytest.mark.parametrize("field,bad_item", [
    ("dynamic", {"iconType": 56, "teamId": "WARDENS", "x": [1], "y": 0.5, "flags": 0}),
    ("static", {"text": "Town", "x": [1], "y": 0.5, "mapMarkerType": "Major"}),
])
def test_invalid_nested_map_item_cannot_replace_the_last_good_snapshot(
    api: WarAPI, field: str, bad_item: dict,
) -> None:
    async def scenario() -> None:
        original = await war_map.world_map()
        path = f"/maps/DeadLandsHex/{'static' if field == 'static' else 'dynamic/public'}"
        key = "mapTextItems" if field == "static" else "mapItems"
        ttl = war_api.STATIC_TTL if field == "static" else war_api.DYNAMIC_TTL
        war_api._cache.entries[path].fetched -= ttl + 1
        war_map._snap.built -= war_map.SNAPSHOT_TTL + 1

        def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith(path):
                return httpx.Response(200, json={key: [bad_item]})
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        stale = await war_map.world_map()
        assert stale["availability"] == "stale"
        assert stale["updated_at"] == original["updated_at"]
        assert stale["regions"] == original["regions"]

    asyncio.run(scenario())


def test_invalid_nested_dynamic_item_keeps_cached_selected_region(api: WarAPI) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_regions(["DeadLandsHex"])
        path = "/maps/DeadLandsHex/dynamic/public"
        war_api._cache.entries[path].fetched -= war_api.DYNAMIC_TTL + 1

        def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith(path):
                return httpx.Response(200, json={"mapItems": [
                    {"iconType": 56, "teamId": "WARDENS", "x": [1], "y": 0.5},
                ]})
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        stale = await war_map.world_map_regions(["DeadLandsHex"])
        assert stale["availability"] == "stale"
        assert stale["regions"][0]["items"] == original["regions"][0]["items"]

    asyncio.run(scenario())


@pytest.mark.parametrize("field,value", [
    ("teamId", None), ("iconType", []), ("flags", "0"), ("x", True), ("y", float("nan")),
])
def test_invalid_dynamic_fields_do_not_replace_cached_items(api: WarAPI, field: str, value: object) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_regions(["DeadLandsHex"])
        path = "/maps/DeadLandsHex/dynamic/public"
        war_api._cache.entries[path].fetched -= war_api.DYNAMIC_TTL + 1
        item = {"teamId": "WARDENS", "iconType": 56, "x": 0.4, "y": 0.5, "flags": 0}
        item[field] = value

        def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith(path):
                return httpx.Response(200, content=json.dumps({"mapItems": [item]}).encode())
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        stale = await war_map.world_map_regions(["DeadLandsHex"])
        assert stale["availability"] == "stale"
        assert stale["regions"][0]["items"] == original["regions"][0]["items"]

    asyncio.run(scenario())


@pytest.mark.parametrize("field,value", [
    ("resistanceStartTime", []), ("conquestStartTime", {}), ("requiredVictoryTowns", "many"),
])
def test_invalid_optional_war_fields_do_not_replace_cached_snapshot(api: WarAPI, field: str, value: object) -> None:
    async def scenario() -> None:
        original = await war_map.world_map_overview()
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        war = {"warNumber": 141, "winner": "NONE", field: value}

        def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/war"):
                return httpx.Response(200, json=war)
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        stale = await war_map.world_map_overview()
        assert stale["availability"] == "stale"
        assert stale["war_number"] == original["war_number"]
        assert stale["updated_at"] == original["updated_at"]

    asyncio.run(scenario())


def test_timed_out_queue_does_not_cool_down_unrequested_regions(
    api: WarAPI, monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        api.maps = [
            "DeadLandsHex", "LochMorHex", "GreatMarchHex", "KingsCageHex", "StoneCradleHex",
            "WestgateHex", "MarbanHollowHex", "GodcroftsHex", "AcrithiaHex", "KalokaiHex",
        ]
        overview = await war_map.world_map_overview()
        ordered = [region["key"] for region in overview["regions"]]
        blocked, healthy = set(ordered[:8]), set(ordered[8:])

        async def respond(request: httpx.Request) -> httpx.Response:
            if any(request.url.path.endswith(f"/{key}/dynamic/public") for key in blocked):
                await asyncio.Event().wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        monkeypatch.setattr(war_map, "DETAILS_TIMEOUT", 0.05, raising=False)
        first = await asyncio.wait_for(war_map.world_map_regions(ordered), timeout=1)
        assert first["availability"] == "stale"
        assert datetime.fromisoformat(first["next_update_at"]) <= datetime.now(UTC) + timedelta(seconds=5)

        second = await asyncio.wait_for(war_map.world_map_regions(ordered), timeout=1)
        results = {region["key"]: region["items"] for region in second["regions"]}
        assert second["availability"] == "stale"
        assert all(results[key] for key in healthy)
        assert all(not results[key] for key in blocked)

    asyncio.run(scenario())


def test_timing_out_behind_another_map_request_does_not_poison_overview(
    api: WarAPI, monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        started = asyncio.Event()
        resume = asyncio.Event()

        async def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/DeadLandsHex/dynamic/public"):
                started.set()
                await resume.wait()
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        monkeypatch.setattr(war_map, "DETAILS_TIMEOUT", 0.05, raising=False)
        pending = asyncio.create_task(war_map.world_map())
        await asyncio.wait_for(started.wait(), timeout=1)

        temporary = await asyncio.wait_for(war_map.world_map_regions(["DeadLandsHex"]), timeout=1)
        assert temporary["availability"] == "offline"
        resume.set()
        assert (await asyncio.wait_for(pending, timeout=1))["availability"] == "live"
        overview = await asyncio.wait_for(war_map.world_map_overview(), timeout=1)
        assert overview["availability"] == "live"
        assert overview["war_number"] == 141

    asyncio.run(scenario())


def test_concurrent_war_refreshes_do_not_overwrite_newer_war_state(api: WarAPI) -> None:
    async def scenario() -> None:
        started = asyncio.Event()
        second_started = asyncio.Event()
        resume = asyncio.Event()
        calls = 0

        async def respond(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            if request.url.path.endswith("/war"):
                calls += 1
                if calls == 1:
                    started.set()
                    await resume.wait()
                    return httpx.Response(200, json={"warNumber": 141, "winner": "NONE"})
                second_started.set()
                return httpx.Response(200, json={"warNumber": 142, "winner": "NONE"})
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        first = asyncio.create_task(war_api.current_war())
        await asyncio.wait_for(started.wait(), timeout=1)
        second = asyncio.create_task(war_api.current_war())
        await asyncio.sleep(0)
        assert not second_started.is_set()
        resume.set()
        first_war, second_war = await asyncio.wait_for(asyncio.gather(first, second), timeout=1)
        assert first_war["warNumber"] == second_war["warNumber"] == 141
        assert calls == 1

        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142
        assert war_api._cache.entries["/war"].data["warNumber"] == 142

    asyncio.run(scenario())


def test_cancelled_war_refresh_releases_waiting_request(api: WarAPI) -> None:
    async def scenario() -> None:
        started = asyncio.Event()
        calls = 0

        async def respond(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            if request.url.path.endswith("/war"):
                calls += 1
                if calls == 1:
                    started.set()
                    await asyncio.Event().wait()
                return httpx.Response(200, json={"warNumber": 142, "winner": "NONE"})
            return api.respond(request)

        api.transport = httpx.MockTransport(respond)
        first = asyncio.create_task(war_api.current_war())
        await asyncio.wait_for(started.wait(), timeout=1)
        second = asyncio.create_task(war_api.current_war())
        await asyncio.sleep(0)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        assert (await asyncio.wait_for(second, timeout=1))["warNumber"] == 142

    asyncio.run(scenario())


@pytest.mark.parametrize("method,snapshot", [
    ("world_map", "_snap"), ("world_map_overview", "_overview_snap"),
])
def test_war_change_while_build_client_closes_does_not_publish_old_snapshot_as_live(
    api: WarAPI, monkeypatch: pytest.MonkeyPatch, method: str, snapshot: str,
) -> None:
    async def scenario() -> None:
        build = getattr(war_map, method)
        original = await build()
        getattr(war_map, snapshot).built -= war_map.SNAPSHOT_TTL + 1
        closing = asyncio.Event()
        resume = asyncio.Event()

        class GateClient:
            async def __aenter__(self) -> httpx.AsyncClient:
                self.client = api.client()
                return await self.client.__aenter__()

            async def __aexit__(self, *exc: object) -> None:
                await self.client.__aexit__(*exc)
                closing.set()
                await resume.wait()

        monkeypatch.setattr(war_map, "get_http_client", GateClient)
        pending = asyncio.create_task(build())
        await asyncio.wait_for(closing.wait(), timeout=1)
        api.war_number = 142
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142
        resume.set()

        stale = await asyncio.wait_for(pending, timeout=1)
        assert stale["availability"] == "stale"
        assert stale["war_number"] == original["war_number"]
        assert stale["regions"] == original["regions"]

    asyncio.run(scenario())


def test_war_change_while_regions_client_closes_does_not_publish_old_summary(
    api: WarAPI, monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        assert (await war_api.world_regions())["war"]["number"] == 141
        closing = asyncio.Event()
        resume = asyncio.Event()
        calls = 0

        class GateClient:
            async def __aenter__(self) -> httpx.AsyncClient:
                self.client = api.client()
                return await self.client.__aenter__()

            async def __aexit__(self, *exc: object) -> None:
                await self.client.__aexit__(*exc)
                closing.set()
                await resume.wait()

        def client():
            nonlocal calls
            calls += 1
            return GateClient() if calls == 1 else api.client()

        monkeypatch.setattr(war_api, "get_http_client", client)
        pending = asyncio.create_task(war_api.world_regions())
        await asyncio.wait_for(closing.wait(), timeout=1)
        api.war_number = 142
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        assert (await war_api.current_war())["warNumber"] == 142
        resume.set()

        with pytest.raises(ValueError):
            await asyncio.wait_for(pending, timeout=1)

    asyncio.run(scenario())


def test_regions_ignore_unavailable_official_home_maps(api: WarAPI) -> None:
    from app.api.v1.world import read_regions

    async def scenario() -> None:
        api.maps = ["HomeRegionC", "DeadLandsHex", "HomeRegionW", "LochMorHex"]
        api.offline.update({"/maps/HomeRegionC/static", "/maps/HomeRegionW/static"})

        result = await read_regions()
        assert result.availability == "live"
        assert {region.key for region in result.regions} == {"DeadLandsHex", "LochMorHex"}
        assert result.war.victory_towns == {"wardens": 1, "colonials": 1}
        assert "/maps/HomeRegionC/static" not in api.calls
        assert "/maps/HomeRegionW/static" not in api.calls

        api.offline.add("/war")
        war_api._cache.entries["/war"].fetched -= war_api.MAPS_TTL + 1
        stale = await read_regions()
        assert stale.availability == "stale"
        assert stale.regions == result.regions

    asyncio.run(scenario())


def test_regions_still_fail_when_a_regular_hex_is_unavailable(api: WarAPI) -> None:
    from app.api.v1.world import read_regions
    from app.core.errors import AppError

    async def scenario() -> None:
        api.maps = ["HomeRegionC", "DeadLandsHex", "HomeRegionW", "LochMorHex"]
        api.offline.update({"/maps/HomeRegionC/static", "/maps/HomeRegionW/static", "/maps/LochMorHex/static"})

        with pytest.raises(AppError) as error:
            await read_regions()
        assert error.value.status_code == 502
        assert error.value.code == "war_api_unavailable"

    asyncio.run(scenario())


def test_regions_do_not_invent_totals_when_only_home_maps_exist(api: WarAPI) -> None:
    async def scenario() -> None:
        api.maps = ["HomeRegionC", "HomeRegionW"]
        api.offline.update({"/maps/HomeRegionC/static", "/maps/HomeRegionW/static"})
        with pytest.raises(ValueError):
            await war_api.world_regions()

    asyncio.run(scenario())
