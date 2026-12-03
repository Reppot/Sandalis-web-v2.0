from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

from app.core.i18n import Translator
from app.services.discord_bot import order_embed


def test_order_embed_escapes_user_supplied_markdown():
    line = SimpleNamespace(id=uuid4(), quantity=1, unit="unit", item_code=None,
                           name="[Rifle](https://evil.example)")
    report = SimpleNamespace(
        id=uuid4(), title="**Important**", lines=[line], status="open", due_date=None,
        meta={"region": "[Port](https://evil.example)"}, assignees=[],
        created_at=datetime.now(UTC), created_by_name="@everyone", created_by="author",
    )
    embed = order_embed(report, Translator(locale="en"), {})
    assert r"\*\*Important\*\*" in embed["title"]
    assert r"\[Port\]\(https://evil.example\)" in embed["description"]
    assert r"\[Rifle\]\(https://evil.example\)" in embed["description"]
    assert "@everyone" not in embed["footer"]["text"]
