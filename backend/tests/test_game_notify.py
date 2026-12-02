"""War-end notifications are independent from supply-scoring activity."""
from __future__ import annotations

from sqlalchemy import select

from app.core.db import AsyncSessionLocal
from app.core.permissions import ClanRole
from app.core.tenancy import bypass_clan_filter, clan_scope
from app.models.clan_settings import ClanSettings
from app.models.mail import ClanMail
from app.models.rbac import ClanMembership, User
from app.services import game_notify
from tests.conftest import run, seed_clan


def test_ended_war_notifies_owner_even_when_scoring_is_disabled(db, monkeypatch):
    async def ended_war() -> dict[str, object]:
        return {"warNumber": 142, "winner": "WARDENS"}

    monkeypatch.setattr(game_notify, "current_war", ended_war)

    async def main() -> None:
        await seed_clan("CLAN_A")
        async with AsyncSessionLocal() as session:
            session.add(User(id="owner-1", display_name="Commander"))
            with clan_scope("CLAN_A"):
                session.add(ClanMembership(user_id="owner-1", role=ClanRole.OWNER, is_active=True))
                session.add(ClanSettings(clan_id="CLAN_A", game_settings={"enabled": False}))
                    await session.commit()

        await game_notify.check_clan("CLAN_A")
        await game_notify.check_clan("CLAN_A")

        async with AsyncSessionLocal() as session:
            with bypass_clan_filter():
                mails = (await session.execute(
                    select(ClanMail).where(
                        ClanMail.clan_id == "CLAN_A", ClanMail.kind == "faction_select",
                    )
                )).scalars().all()
                settings = (await session.execute(
                    select(ClanSettings).where(ClanSettings.clan_id == "CLAN_A")
                )).scalar_one()
            assert len(mails) == 1
            assert mails[0].recipient_id == "owner-1"
            assert mails[0].payload == {"war": 142, "clan": "Alpha"}
            assert settings.game_state["faction_reminder_war"] == 142

        from app.services.notify_dispatch import SECTION
        assert SECTION["faction_select"] == "?tab=clan&view=management"

    run(main())


def test_active_war_is_not_considered_finished():
    assert not game_notify._war_finished({"winner": "NONE"})
    assert not game_notify._war_finished({"winner": None})
    assert game_notify._war_finished({"winner": "COLONIALS"})
