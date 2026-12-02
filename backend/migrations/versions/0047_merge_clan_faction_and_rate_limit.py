"""Merge the clan faction and shared rate-limit migration branches."""
from __future__ import annotations

revision = "0047_merge_clan_faction_and_rate_limit"
down_revision = (
    "0046_clan_faction_stockpile_names",
    "0046_api_rate_limit_buckets",
)
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Join two independent schema changes without altering database objects."""
    pass


def downgrade() -> None:
    """Restore the two parent revisions; their own downgrades own the schema changes."""
    pass
