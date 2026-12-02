"""Resolve clan faction and the site-wide catalog visibility override."""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.catalog import CatalogItem
from app.models.content import AppContent
from app.models.rbac import Clan


async def effective_faction(session: AsyncSession, clan_id: str) -> str | None:
    """Return the clan faction, or None when the site owner enabled both factions."""
    setting = (await session.execute(
        select(AppContent.payload).where(
            AppContent.kind == "site_setting",
            AppContent.key == "faction_visibility",
            AppContent.is_active.is_(True),
        )
    )).scalar_one_or_none() or {}
    if setting.get("show_both_factions") is True:
        return None
    return (await session.execute(select(Clan.faction).where(Clan.id == clan_id))).scalar_one_or_none()


def item_faction_values(faction: str) -> tuple[str, ...]:
    return ("warden", "wardens") if faction == "wardens" else ("colonial", "colonials")


def recipe_faction_values(faction: str) -> tuple[str, ...]:
    return ("warden", "wardens") if faction == "wardens" else ("colonial", "colonials")


async def visible_item_codes(session: AsyncSession, clan_id: str, codes: set[str]) -> set[str]:
    """Catalog codes the clan may see, including neutral items and the site override."""
    if not codes:
        return set()
    faction = await effective_faction(session, clan_id)
    stmt = select(CatalogItem.code).where(CatalogItem.code.in_(codes))
    if faction:
        stmt = stmt.where(CatalogItem.faction.in_((*item_faction_values(faction), "neutral")))
    return set((await session.execute(stmt)).scalars().all())
