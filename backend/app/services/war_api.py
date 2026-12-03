"""Официальный Foxhole War API: регионы текущей войны, города и их владельцы.

Источник — https://github.com/clapfoot/warapi (публичный, без ключа). Данные кешируются
в памяти процесса и запрашиваются с ETag (If-None-Match -> 304), как просит README:
статическая карта (названия городов и координаты) — раз в 6 часов, динамическая
(владельцы, постройки) — не чаще раза в минуту, список регионов — раз в час.

Постройки (mapItems) привязываются к ближайшему подписанному городу (mapTextItems):
ратуша/реликвия/крепость дают владельца и флаг «город победы», депо/порт/заводы —
список объектов города.
"""
from __future__ import annotations

import asyncio
import functools
import json
import math
import re
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final

import httpx

API_ROOT: Final[str] = "https://war-service-live.foxholeservices.com/api/worldconquest"
STATIC_TTL: Final[int] = 6 * 3600
DYNAMIC_TTL: Final[int] = 60
MAPS_TTL: Final[int] = 3600
FAILURE_RETRY: Final[int] = 600
# War API lists these home maps, but does not expose their map data.
HOME_REGIONS: Final[frozenset[str]] = frozenset({"HomeRegionC", "HomeRegionW"})
# объект дальше этого (в долях карты региона) к городу не относится
NEAR: Final[float] = 0.12

# iconType -> ключ постройки города (README War API, «Map Icons»)
TOWN_HALLS: Final[frozenset[int]] = frozenset({56, 57, 58, 45, 46, 47, 27})
FACILITIES: Final[dict[int, str]] = {
    33: "storage", 52: "seaport", 17: "refinery", 34: "factory", 51: "mpf", 11: "hospital",
    12: "garage", 18: "shipyard", 39: "construction_yard", 19: "engineering", 37: "rocket_site",
    60: "intel", 83: "weather", 88: "aircraft_depot", 89: "aircraft_factory",
}
FLAG_VICTORY: Final[int] = 0x01
FLAG_SCORCHED: Final[int] = 0x10
TEAMS: Final[dict[str, str]] = {"WARDENS": "wardens", "COLONIALS": "colonials"}


def region_slug(name: str) -> str:
    return re.sub(r"[^a-z]", "", name.lower())


@functools.cache
def _known_names() -> dict[str, str]:
    """Принятые в игре написания регионов (seed content, kind=region): Deadlands, Allod's Bight."""
    path = Path(__file__).resolve().parents[1] / "seed/data/content.json"
    rows = json.loads(path.read_text(encoding="utf-8"))
    return {region_slug(r["payload"]["name"]): r["payload"]["name"] for r in rows if r.get("kind") == "region"}


def region_name(key: str) -> str:
    """DeadLandsHex -> Deadlands (по справочнику), новый регион -> разбивка CamelCase."""
    base = re.sub(r"Hex$", "", key)
    return _known_names().get(region_slug(base)) or re.sub(r"(?<=[a-z])(?=[A-Z])", " ", base)


@dataclass
class _Cached:
    data: Any = None
    etag: str | None = None
    fetched: float = 0.0
    checked_at: datetime | None = None
    stale: bool = False
    failed_at: float | None = None
    retry_at: datetime | None = None
    war_number: int | None = None


@dataclass
class _Cache:
    entries: dict[str, _Cached] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    war_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    war_generation: int = 0


_cache = _Cache()


def get_http_client() -> httpx.AsyncClient:
    """Фабрика клиента — тесты подменяют её (monkeypatch)."""
    return httpx.AsyncClient(timeout=15, headers={"User-Agent": "SindarisTerminal/2.0"})


def _finite_number(value: Any) -> bool:
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _validate_response(path: str, data: Any) -> None:
    if path == "/maps":
        if not isinstance(data, list) or not all(isinstance(key, str) for key in data):
            raise ValueError("Invalid War API map list")
        return
    if not isinstance(data, dict):
        raise ValueError("Invalid War API object")
    if path == "/war":
        number = data.get("warNumber")
        winner = data.get("winner")
        if type(number) is not int or number < 0 or not isinstance(winner, str) or winner not in {"NONE", "WARDENS", "COLONIALS"}:
            raise ValueError("Invalid War API war state")
        for field in ("resistanceStartTime", "conquestStartTime", "requiredVictoryTowns"):
            value = data.get(field)
            if value is not None and (type(value) is not int or value < 0):
                raise ValueError("Invalid War API war state field")
    field = "mapTextItems" if path.endswith("/static") else "mapItems" if path.endswith("/dynamic/public") else None
    items = data.get(field) if field else None
    if field and (not isinstance(items, list) or not all(isinstance(item, dict) for item in items)):
        raise ValueError("Invalid War API map items")
    for item in items or []:
        if not _finite_number(item.get("x")) or not _finite_number(item.get("y")):
            raise ValueError("Invalid War API map coordinates")
        if field == "mapItems":
            team, icon, flags = item.get("teamId"), item.get("iconType"), item.get("flags")
            if (
                not isinstance(team, str) or team not in {"NONE", "WARDENS", "COLONIALS"}
                or type(icon) is not int or icon < 0 or type(flags) is not int or flags < 0
            ):
                raise ValueError("Invalid War API map icon")
        elif not isinstance(item.get("text"), str) or item.get("mapMarkerType") not in ("Major", "Minor"):
            raise ValueError("Invalid War API map label")


async def _get(client: httpx.AsyncClient, path: str, ttl: int, *, allow_stale: bool = True) -> Any:
    if path == "/war":
        async with _cache.war_lock:
            return await _get_entry(client, path, ttl, allow_stale=allow_stale)
    return await _get_entry(client, path, ttl, allow_stale=allow_stale)


async def _get_entry(client: httpx.AsyncClient, path: str, ttl: int, *, allow_stale: bool) -> Any:
    entry = _cache.entries.setdefault(path, _Cached())
    if entry.failed_at is not None and time.monotonic() - entry.failed_at < FAILURE_RETRY:
        if allow_stale and entry.data is not None:
            return entry.data
        raise ValueError("War API retry is scheduled")
    if entry.data is not None and time.monotonic() - entry.fetched < ttl:
        return entry.data
    dynamic = path.endswith("/dynamic/public")
    generation = _war_generation()
    war = _cached_war() if dynamic else None
    dynamic_war = war.get("warNumber") if war is not None else None
    headers = {"If-None-Match": entry.etag} if entry.etag else {}
    try:
        r = await client.get(f"{API_ROOT}{path}", headers=headers)
        if r.status_code == 304 and entry.data is not None:
            data, etag = entry.data, entry.etag
        else:
            r.raise_for_status()
            data, etag = r.json(), r.headers.get("ETag")
            _validate_response(path, data)
    except (httpx.HTTPError, ValueError):
        if path == "/war" and not entry.stale:
            _cache.war_generation += 1
        entry.stale = True
        entry.failed_at = time.monotonic()
        entry.retry_at = datetime.now(UTC) + timedelta(seconds=FAILURE_RETRY)
        if allow_stale and entry.data is not None:
            return entry.data            # War API недоступен — отдаём последнее известное
        raise
    if dynamic and generation != _war_generation():
        raise ValueError("War API: состояние войны изменилось во время загрузки")
    if path == "/war":
        previous = entry.data if isinstance(entry.data, dict) else None
        fields = ("warNumber", "winner", "resistanceStartTime")
        if entry.stale or (previous is not None and any(previous.get(field) != data.get(field) for field in fields)):
            _cache.war_generation += 1
        if previous is not None and previous.get("warNumber") != data.get("warNumber"):
            for cached_path in list(_cache.entries):
                if cached_path == "/maps" or cached_path.endswith("/dynamic/public"):
                    _cache.entries.pop(cached_path, None)
    entry.data, entry.etag, entry.fetched = data, etag, time.monotonic()
    entry.checked_at, entry.stale, entry.failed_at, entry.retry_at = datetime.now(UTC), False, None, None
    if dynamic:
        entry.war_number = dynamic_war
    return entry.data


def _cache_freshness(paths: list[str]) -> tuple[bool, str | None]:
    """Whether any requested data is stale, and when its oldest value was confirmed."""
    entries = [_cache.entries[path] for path in paths if path in _cache.entries]
    checked = [entry.checked_at for entry in entries if entry.checked_at is not None]
    return any(entry.stale for entry in entries), min(checked).isoformat() if checked else None


def _cache_retry_at(paths: list[str]) -> str | None:
    retries = [_cache.entries[path].retry_at for path in paths if path in _cache.entries]
    scheduled = [retry for retry in retries if retry is not None]
    return max(scheduled).isoformat() if scheduled else None


def _cached_dynamic(path: str, war_number: int | None) -> dict[str, Any] | None:
    entry = _cache.entries.get(path)
    if war_number is None or entry is None or entry.war_number != war_number:
        return None
    return entry.data if isinstance(entry.data, dict) else None


def _mark_dynamic_failed(path: str) -> None:
    entry = _cache.entries.setdefault(path, _Cached())
    now = time.monotonic()
    if entry.failed_at is not None and now - entry.failed_at < FAILURE_RETRY:
        return
    entry.stale = True
    entry.failed_at = now
    entry.retry_at = datetime.now(UTC) + timedelta(seconds=FAILURE_RETRY)


def _cached_war() -> dict[str, Any] | None:
    entry = _cache.entries.get("/war")
    if entry is None or entry.stale or not isinstance(entry.data, dict):
        return None
    return entry.data


def _war_generation() -> int:
    return _cache.war_generation


def _war_cache_due() -> bool:
    entry = _cache.entries.get("/war")
    return entry is not None and time.monotonic() - entry.fetched >= MAPS_TTL


def _towns(static: dict[str, Any], dynamic: dict[str, Any]) -> list[dict[str, Any]]:
    towns = [
        {"name": t["text"], "major": t.get("mapMarkerType") == "Major", "x": round(float(t["x"]), 4),
         "y": round(float(t["y"]), 4), "owner": None, "victory": False, "scorched": False, "facilities": []}
        for t in static.get("mapTextItems") or [] if t.get("text")
    ]
    if not towns:
        return []
    for item in dynamic.get("mapItems") or []:
        icon = int(item.get("iconType") or 0)
        if icon not in TOWN_HALLS and icon not in FACILITIES:
            continue
        x, y = float(item.get("x", 0)), float(item.get("y", 0))
        # ратуша — у ближайшего крупного города, постройка — у ближайшего любого
        pool = [t for t in towns if t["major"]] if icon in TOWN_HALLS else towns
        town = min(pool or towns, key=lambda t: math.hypot(t["x"] - x, t["y"] - y))
        if math.hypot(town["x"] - x, town["y"] - y) > NEAR:
            continue
        if icon in TOWN_HALLS:
            flags = int(item.get("flags") or 0)
            town["owner"] = TEAMS.get(str(item.get("teamId")), "neutral")
            town["victory"] = town["victory"] or bool(flags & FLAG_VICTORY)
            town["scorched"] = town["scorched"] or bool(flags & FLAG_SCORCHED)
        elif FACILITIES[icon] not in town["facilities"]:
            town["facilities"].append(FACILITIES[icon])
    return sorted(towns, key=lambda t: (not t["major"], t["name"]))


async def world_regions() -> dict[str, Any]:
    """Регионы текущей войны с городами. Кеш общий для всех пользователей процесса."""
    async with _cache.lock, get_http_client() as client:
        paths = ["/war", "/maps"]
        war = await _get(client, "/war", MAPS_TTL)
        generation = _war_generation()
        war_stale = _cache.entries["/war"].stale
        if war_stale:
            maps_entry = _cache.entries.get("/maps")
            if maps_entry is None or maps_entry.data is None:
                raise ValueError("War API: нет сохранённого списка регионов")
            maps = maps_entry.data
        else:
            maps = await _get(client, "/maps", MAPS_TTL)
        maps = [key for key in maps if key not in HOME_REGIONS]
        sem = asyncio.Semaphore(8)

        async def one(key: str) -> dict[str, Any] | None:
            async with sem:
                static_path = f"/maps/{key}/static"
                dynamic_path = f"/maps/{key}/dynamic/public"
                paths.extend((static_path, dynamic_path))
                try:
                    static = await _get(client, static_path, STATIC_TTL)
                    if war_stale:
                        dynamic = _cached_dynamic(dynamic_path, war.get("warNumber"))
                        if dynamic is None:
                            return None
                    else:
                        dynamic = await _get(client, dynamic_path, DYNAMIC_TTL)
                except (httpx.HTTPError, ValueError):
                    return None
            towns = _towns(static, dynamic)
            owners = [t["owner"] for t in towns if t["major"] and t["owner"]]
            return {
                "key": key,
                "name": region_name(key),
                "towns": towns,
                "colonials": owners.count("colonials"),
                "wardens": owners.count("wardens"),
                "victory": sum(1 for t in towns if t["victory"]),
            }

        regions = [r for r in await asyncio.gather(*(one(k) for k in maps or [])) if r]
        if generation != _war_generation():
            raise ValueError("War API: состояние войны изменилось во время загрузки")
        if not maps or len(regions) != len(maps):
            raise ValueError("War API: неполный список регионов")
        stale, updated_at = _cache_freshness(paths)
    if generation != _war_generation():
        raise ValueError("War API: состояние войны изменилось во время загрузки")
    regions.sort(key=lambda r: r["name"])
    victory = {"colonials": 0, "wardens": 0}
    for r in regions:
        for t in r["towns"]:
            if t["victory"] and t["owner"] in victory:
                victory[t["owner"]] += 1
    return {
        "war": {
            "number": war.get("warNumber"),
            "winner": war.get("winner"),
            "required_victory_towns": war.get("requiredVictoryTowns"),
            "started_at": war.get("conquestStartTime"),
            "victory_towns": victory,
        },
        "regions": regions,
        "source": "https://war-service-live.foxholeservices.com",
        "availability": "stale" if stale else "live",
        "updated_at": updated_at,
    }


def reset_cache() -> None:
    _cache.entries.clear()
    _cache.war_generation += 1
    _cache.war_lock = asyncio.Lock()


async def current_war() -> dict[str, Any] | None:
    """Текущая война (номер, начало): для сезонов очков снабжения. Сбой War API — None."""
    try:
        async with get_http_client() as client:
            return await _get(client, "/war", MAPS_TTL)
    except Exception:  # noqa: BLE001 — сезон тогда считается по последним 30 дням
        return None
